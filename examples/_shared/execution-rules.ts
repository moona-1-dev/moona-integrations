/**
 * Pure decision logic for settling and recovering a Base-originated request, with no network and no clock of its own. Every function
 * takes the facts a caller has already read and returns what the contracts would do, with the rule it mirrors named. The single-shot
 * examples 10 to 13 read the chain, call these, build calldata and simulate with `eth_call`; they never send.
 *
 * Mirrors, at the protocol commit recorded in `provenance/manifest.json`:
 *   - `MoonaRHReceiver.tryCreate`, `tryBuy`, `tryRefund`, `claimUnusedBudget`        (`assessReceiver`)
 *   - `MoonaIntentRouter._preflight` and `MoonaToken.transferWithSellAuthorization`  (`sellExecutionViolations`)
 *   - `MoonaRefundEscrow.release` and `collectDeferredRefund`                        (`escrowActions`)
 *   - `MoonaLayerZeroAdapter.lzReceive`, as far as its guards are readable           (`assessRedelivery`)
 * A mirror is a prediction. The contract is the authority: simulate the built call before sending anything.
 */
import { getAddress, isAddressEqual, type Address, type Hex } from 'viem';
import { Action, Terminal } from '../../vendor/core/codec.ts';
import { EXECUTOR_NONCE_SHIFT, nonceExecutor, type SellIntentMessage } from '../09-base-sell-sign.ts';

// ---------------------------------------------------------------------------------------------------------------------------
// MoonaRHReceiver (Robinhood Chain): CREATE, BUY and every refund path of a request, keyed by its commitment.
// ---------------------------------------------------------------------------------------------------------------------------

export type ReceiverAction = 'try-create' | 'try-buy' | 'try-refund' | 'claim-unused-budget';

/** The fields of `MoonaRHReceiver.state(c)` the rules read, plus `nativeRefunds(c)`. */
export interface ReceiverStateView {
  readonly commitment: Hex;
  readonly authenticated: boolean;
  readonly terminal: number;
  readonly creditedPrincipal: bigint;
  readonly refundable: bigint;
  readonly budget: bigint;
  readonly nativeRefunds: bigint;
}

/** The fields of `MoonaRHReceiver.request(c)` the rules read. */
export interface ReceiverRequestView {
  readonly action: number;
  readonly creator: Address;
  readonly executor: Address;
  readonly refundTo: Address;
  readonly principal: bigint;
  readonly executionReward: bigint;
  readonly expiry: bigint;
}

export interface Blocked {
  readonly action: ReceiverAction;
  /** The contract error the call would revert with, then the rule in words. */
  readonly rule: string;
}

export interface ReceiverAssessment {
  /** False while the receiver has recorded neither leg: it holds no request under this commitment. */
  readonly known: boolean;
  readonly expired: boolean;
  /** Which legs an open, unexpired request still lacks. Either may arrive first; neither is more urgent. */
  readonly waitingFor: readonly ('authorization' | 'funding')[];
  /** What this caller may do now, in the order a person would try them. */
  readonly permitted: readonly ReceiverAction[];
  readonly blocked: readonly Blocked[];
  /** Who is paid by `tryRefund` and `claimUnusedBudget`: always the request's `refundTo`, never the caller. */
  readonly paidTo: Address | null;
}

/**
 * What `caller` may do with a request at time `now` (Robinhood Chain's block timestamp).
 *
 * `tryCreate` is open to anyone; the request's executor is carried and not enforced. `tryBuy` is for the executor named in the
 * commitment or the buyer (`WrongExecutor` otherwise). `tryRefund` and `claimUnusedBudget` are open to anyone and pay `refundTo`.
 * Execution needs `now < expiry`; a refund of an open request needs `now >= expiry`.
 */
export function assessReceiver(state: ReceiverStateView, request: ReceiverRequestView | null, caller: Address, now: bigint): ReceiverAssessment {
  const zeroCommitment = /^0x0{64}$/.test(state.commitment);
  if (zeroCommitment || request === null) {
    return {
      known: false, expired: false, waitingFor: [], permitted: [], paidTo: null,
      blocked: (['try-create', 'try-buy', 'try-refund', 'claim-unused-budget'] as const).map((action) => ({
        action,
        rule: `${action === 'try-create' || action === 'try-buy' ? 'NotAuthenticated' : 'InvalidTransition'}: the receiver has recorded nothing under this commitment (neither the LayerZero authorization nor an Across fill)`,
      })),
    };
  }
  const open = state.terminal === Terminal.OPEN;
  const expired = now >= request.expiry;
  const funded = request.principal !== 0n && state.creditedPrincipal === request.principal;
  const permitted: ReceiverAction[] = [];
  const blocked: Blocked[] = [];

  const executable: { reason: string | null } = { reason: null };
  if (!state.authenticated) executable.reason = 'NotAuthenticated: the LayerZero authorization has not been delivered';
  else if (!open) executable.reason = `InvalidTransition: the request already ended (terminal ${state.terminal})`;
  else if (!funded) executable.reason = 'InvalidTransition: the Across fill has not credited the principal (or it arrived after expiry, or was a duplicate)';
  else if (expired) executable.reason = 'InvalidTransition: the request has expired (execution needs block.timestamp < expiry)';
  else if (state.budget < request.executionReward) executable.reason = 'InvalidTransition: the execution budget is below the reward';

  const execution: ReceiverAction | null = request.action === Action.CREATE ? 'try-create' : request.action === Action.BUY ? 'try-buy' : null;
  for (const action of ['try-create', 'try-buy'] as const) {
    if (action !== execution) {
      blocked.push({ action, rule: `InvalidTransition: this request is a ${request.action === Action.CREATE ? 'CREATE' : 'BUY'}, executed through ${execution}` });
    } else if (executable.reason) {
      blocked.push({ action, rule: executable.reason });
    } else if (action === 'try-buy' && !isAddressEqual(caller, request.executor) && !isAddressEqual(caller, request.creator)) {
      blocked.push({ action, rule: `WrongExecutor: only the executor named in the commitment (${request.executor}) or the buyer (${request.creator}) may execute a BUY` });
    } else {
      permitted.push(action);
    }
  }

  // tryRefund first matures an open, expired request (its credited principal becomes refundable), then pays whatever is refundable.
  const releasable = open && expired ? state.creditedPrincipal : 0n;
  if (state.refundable + releasable > 0n) permitted.push('try-refund');
  else blocked.push({ action: 'try-refund', rule: 'InvalidTransition: nothing is refundable yet (an open request is refundable only from expiry, and only if a fill credited it)' });

  const unusedBudget = state.nativeRefunds + (!open || expired ? state.budget : 0n);
  if (unusedBudget > 0n) permitted.push('claim-unused-budget');
  else blocked.push({ action: 'claim-unused-budget', rule: 'InvalidTransition: no unused execution budget or surplus native value to return (budget is returned once the request ended or expired)' });

  const waitingFor: ('authorization' | 'funding')[] = [];
  if (open && !expired) {
    if (!state.authenticated) waitingFor.push('authorization');
    if (!funded) waitingFor.push('funding');
  }
  return { known: true, expired, waitingFor, permitted, blocked, paidTo: getAddress(request.refundTo) };
}

// ---------------------------------------------------------------------------------------------------------------------------
// MoonaRefundEscrow (Base): the origin leg's refund when Across never fills.
// ---------------------------------------------------------------------------------------------------------------------------

export interface EscrowAssessment {
  /** `release()`: strictly after `fillDeadline`; pays the whole balance to the immutable beneficiary. */
  readonly release: { readonly permitted: boolean; readonly movesValue: boolean; readonly rule: string };
  /** `collectDeferredRefund()`: always callable; moves Across's credit into the escrow and reverts if Across owes it nothing. */
  readonly collect: { readonly permitted: true; readonly rule: string };
}

export function escrowActions(input: { readonly now: bigint; readonly fillDeadline: bigint; readonly balance: bigint }): EscrowAssessment {
  const past = input.now > input.fillDeadline;
  return {
    release: {
      permitted: past,
      movesValue: past && input.balance > 0n,
      rule: past
        ? input.balance > 0n ? 'release pays the escrow balance to the beneficiary' : 'release would be a harmless no-op: the escrow holds nothing yet (Across refunds in a later bundle; release is repeatable)'
        : 'NotExpired: release needs block.timestamp > fillDeadline (at fillDeadline an Across fill can still land)',
    },
    collect: { permitted: true, rule: 'collectDeferredRefund claims Across\'s deferred refund into the escrow; it moves value in, never out, and reverts when there is none to claim' },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// LayerZero re-delivery (INFERRED: the endpoint is not in the protocol's repository).
// ---------------------------------------------------------------------------------------------------------------------------

export type RedeliveryState = 'already-delivered' | 'moot-expired' | 'verified-deliverable' | 'not-verified-or-consumed' | 'payload-mismatch';

/**
 * Whether calling `EndpointV2.lzReceive` for a packet is worth simulating. `endpointPayloadHash` is
 * `endpoint.inboundPayloadHash(receiver, srcEid, sender, nonce)`; `packetPayloadHash` is `keccak256(guid || message)`.
 * The adapter's own guards (`MoonaLayerZeroAdapter.lzReceive`) are source-verified; what the endpoint itself requires is INFERRED
 * from the protocol's own recovery call and its fork tests.
 */
export function assessRedelivery(input: {
  readonly authenticated: boolean;
  readonly guidDelivered: boolean;
  readonly expired: boolean;
  readonly endpointPayloadHash: Hex;
  readonly packetPayloadHash: Hex;
}): { readonly state: RedeliveryState; readonly note: string } {
  if (input.authenticated || input.guidDelivered) return { state: 'already-delivered', note: 'the authorization is recorded: nothing to deliver' };
  if (input.expired) {
    return { state: 'moot-expired', note: 'the request has expired: delivering the authorization can no longer lead to execution (tryBuy and tryCreate need now < expiry); use tryRefund' };
  }
  if (/^0x0{64}$/.test(input.endpointPayloadHash)) {
    return { state: 'not-verified-or-consumed', note: 'the endpoint holds no verified payload for this nonce: the DVNs have not both verified it, or it was already consumed. Wait, or let the request expire and refund' };
  }
  if (input.endpointPayloadHash.toLowerCase() !== input.packetPayloadHash.toLowerCase()) {
    return { state: 'payload-mismatch', note: 'the endpoint holds a different payload hash for this nonce than this packet: do not send' };
  }
  return { state: 'verified-deliverable', note: 'the endpoint holds this packet as verified: any account may call lzReceive (INFERRED), pays Robinhood Chain gas, and earns nothing' };
}

// ---------------------------------------------------------------------------------------------------------------------------
// SELL: who may submit, and what `executeSell` refuses before it moves the seller's tokens.
// ---------------------------------------------------------------------------------------------------------------------------

/** Who may submit `executeSell` for this intent: the executor in bits 96..255 of the nonce, or the seller. Anyone else: `WrongExecutor`. */
export function sellSubmitter(caller: Address, intent: Pick<SellIntentMessage, 'seller' | 'nonce'>): 'seller' | 'bound-executor' | null {
  if (isAddressEqual(caller, intent.seller)) return 'seller';
  const bound = nonceExecutor(intent.nonce);
  return isAddressEqual(caller, bound) ? 'bound-executor' : null;
}

/** The arguments of `MoonaToken.invalidateSellIntentNonces(word, mask)` that cancel exactly one nonce. A Robinhood Chain transaction by the seller. */
export function invalidationFor(nonce: bigint): { readonly word: bigint; readonly mask: bigint } {
  return { word: nonce >> 8n, mask: 1n << (nonce & 0xffn) };
}

export interface SellExecutionFacts {
  readonly caller: Address;
  readonly intent: SellIntentMessage;
  readonly bridgeFee: bigint;
  /** `block.chainid` and `block.timestamp` of Robinhood Chain. */
  readonly chainId: bigint;
  readonly now: bigint;
  /** The router the call goes to (`MoonaIntentRouter`) and what it and the token record. */
  readonly router: Address;
  readonly routerPayoutChainId: bigint;
  readonly bridgeFloor: bigint;
  readonly tokenRouter: Address;
  /** `factory.launchOf(curve)` for the curve passed to `executeSell`. */
  readonly launch: { readonly exists: boolean; readonly token: Address };
  /** The signer recovered from the signature under the Base-scoped domain, or null when no signer could be recovered. */
  readonly recoveredSigner: Address | null;
  /** `curve.graduated()`: selects which of the two signed floors binds. */
  readonly graduated: boolean;
  readonly nonceUsed: boolean;
  readonly sellerBalance: bigint;
}

export interface SellViolation {
  readonly stage: 'router-preflight' | 'token' | 'custody';
  readonly error: string;
  readonly rule: string;
}

/** The floor that binds: the pool's after graduation, the curve's before. */
export function bindingFloor(intent: Pick<SellIntentMessage, 'minQuoteOutCurve' | 'minQuoteOutPool'>, graduated: boolean): bigint {
  return graduated ? intent.minQuoteOutPool : intent.minQuoteOutCurve;
}

/**
 * Every refusal `MoonaIntentRouter.executeSell` can make before custody, in the contract's own order (`_preflight`: submitter, router,
 * chains, deadline, launch, signature, bridge fee, bridge floor), then the token's checks and the seller's balance. The contract reverts
 * at the first; this lists all so a caller sees everything to fix. Venue-time refusals (`SlippageExceeded`, `ProceedsMismatch`,
 * `PartialFill`, `NoPool`, `TokensRetained`) depend on the market at execution and cannot be mirrored: simulate.
 * Empty list: the checks that run before custody pass.
 */
export function sellExecutionViolations(f: SellExecutionFacts): SellViolation[] {
  const out: SellViolation[] = [];
  const pre = (error: string, rule: string) => out.push({ stage: 'router-preflight', error, rule });
  const tok = (error: string, rule: string) => out.push({ stage: 'token', error, rule });
  const i = f.intent;

  if (sellSubmitter(f.caller, i) === null) {
    pre('WrongExecutor', `only the executor in bits ${EXECUTOR_NONCE_SHIFT}..255 of the signed nonce (${nonceExecutor(i.nonce)}) or the seller (${i.seller}) may submit; an unbound nonce (upper bits zero) is self-submit only`);
  }
  if (!isAddressEqual(i.router, f.router)) pre('WrongRouter', 'intent.router must be the router being called');
  if (i.marketChainId !== f.chainId) pre('WrongMarketChain', `intent.marketChainId must equal the chain it executes on (${f.chainId})`);
  if (i.payoutChainId !== f.routerPayoutChainId) pre('WrongPayoutChain', `intent.payoutChainId must equal the router's payoutChainId() (${f.routerPayoutChainId})`);
  if (f.now > i.deadline) pre('Expired', 'valid while block.timestamp <= deadline; a lapsed intent can never execute and nothing has moved');
  if (!f.launch.exists || !isAddressEqual(f.launch.token, i.token)) pre('UnknownLaunch', 'the curve passed in must be the factory\'s record for intent.token');
  if (f.recoveredSigner === null || !isAddressEqual(f.recoveredSigner, i.seller)) pre('BadSignature', 'the signature must recover intent.seller as plain ECDSA under the Base-scoped domain (ERC-1271 is never consulted)');
  if (f.bridgeFee > i.maxBridgeFee) pre('BridgeFeeTooHigh', `bridgeFee ${f.bridgeFee} exceeds the signed maxBridgeFee ${i.maxBridgeFee}`);
  const minOut = bindingFloor(i, f.graduated);
  if (minOut < f.bridgeFee || minOut - f.bridgeFee < f.bridgeFloor) {
    pre('BelowBridgeMinimum', `the ${f.graduated ? 'pool' : 'curve'} floor ${minOut} minus bridgeFee ${f.bridgeFee} must be at least the router's bridgeFloor() ${f.bridgeFloor}`);
  }

  if (!isAddressEqual(f.tokenRouter, f.router)) tok('IntentNotRouter', 'the token accepts a sell intent only from the router it was created with');
  if (!isAddressEqual(i.router, f.tokenRouter)) tok('IntentWrongRouter', 'intent.router must be the router the token names');
  if (i.tokensIn === 0n) tok('IntentZeroAmount', 'tokensIn must not be zero');
  if (f.nonceUsed) tok('IntentUsed', 'the nonce is already consumed or invalidated for this seller');
  if (f.sellerBalance < i.tokensIn) out.push({ stage: 'custody', error: 'ERC20InsufficientBalance', rule: 'the seller holds fewer tokens than tokensIn on Robinhood Chain' });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Who pays what.
// ---------------------------------------------------------------------------------------------------------------------------

/** The Base-side cost split of a CREATE or BUY from its `Payment`: what the ingress requires of `msg.value`, and where it goes. */
export function originCosts(p: { readonly principal: bigint; readonly fundingInput: bigint; readonly messagingFee: bigint }): {
  readonly msgValue: bigint;
  /** Paid out of `fundingInput - principal`: the Across relay fee. The Across deposit delivers exactly `principal`. */
  readonly acrossRelayFee: bigint;
  /** The LayerZero `quote` for the authorization message, to the wei. Paid on top of `fundingInput`. */
  readonly layerZeroMessagingFee: bigint;
} {
  if (p.fundingInput < p.principal) throw new Error('fundingInput must be at least principal (InvalidRequest)');
  return { msgValue: p.fundingInput + p.messagingFee, acrossRelayFee: p.fundingInput - p.principal, layerZeroMessagingFee: p.messagingFee };
}

/** What the seller is delivered on Base at the very worst the signature allows: the binding floor less the largest fee. */
export function sellReturnWorstCase(intent: Pick<SellIntentMessage, 'minQuoteOutCurve' | 'minQuoteOutPool' | 'maxBridgeFee'>, graduated: boolean): bigint {
  const floor = bindingFloor(intent, graduated);
  return floor > intent.maxBridgeFee ? floor - intent.maxBridgeFee : 0n;
}
