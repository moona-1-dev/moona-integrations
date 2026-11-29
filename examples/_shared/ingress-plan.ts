/**
 * Everything a Base CREATE or BUY needs before it can be encoded, shared by `07-base-create.ts` and `08-base-buy.ts`.
 *
 * It reads the Base ingress and the Across SpokePool (public chain reads), quotes the LayerZero endpoint for the exact
 * AUTHORIZE message, asks the public Across `suggested-fees` API, and assembles `MoonaBaseIngress.Payment` and the
 * `quote` bytes. It never signs and never sends. Nothing here comes from a MOONA service.
 *
 * Which values are contract rules and which are policy:
 *   - CONTRACT RULES are enforced by `ingressRuleViolations` below, each with the contract rule it mirrors.
 *   - POLICY defaults (`EXAMPLE_POLICY`) are the values MOONA's own app uses: a 600 s fill window, a request expiry 3,600 s
 *     after it, a 10 % margin on the relay fee, a quote older than 30 s refused. They are example defaults. The
 *     contracts do not require them, and you may choose others within the contract rules.
 *   - The EXECUTOR is an explicit input. MOONA's executor address is not published (it is not in the registry); name your own
 *     executor or your own buyer address.
 */
import { decodeAbiParameters, encodeAbiParameters, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../../abis/MoonaBaseIngress.ts';
import { moonaAcrossV3AdapterAbi } from '../../vendor/core/MoonaAcrossV3Adapter.ts';
import { Action, AUTHORIZE, authMessage, commitment, requestMessage, type XLaunchRequest, type XRequest } from '../../vendor/core/codec.ts';

/** MOONA's own defaults, as example values only. Source: the protocol's service policy defaults. */
export interface IngressPolicy {
  /** Seconds from the Base block time to the Across fill deadline. */
  readonly fillWindowSeconds: number;
  /** Seconds from the fill deadline to the request's `expiry` (after `expiry` anyone may refund the request). */
  readonly expiryMarginSeconds: number;
  /** Margin added to the relay fee, in basis points of the fee. */
  readonly relayFeeMarginBps: number;
  /** How far behind Base's clock the `timestamp` field of Across's answer may be (Across sets it behind the clock). */
  readonly quoteTimestampMaxLagSeconds: number;
  /** A built plan is not sent when it is older than this. */
  readonly planMaxAgeSeconds: number;
}

export const EXAMPLE_POLICY: IngressPolicy = Object.freeze({
  fillWindowSeconds: 600,
  expiryMarginSeconds: 3_600,
  relayFeeMarginBps: 1_000,
  quoteTimestampMaxLagSeconds: 600,
  planMaxAgeSeconds: 30,
});

/** The Across API origin the protocol's own service defaults to. Across's production API asks for the caller's own key. */
export const DEFAULT_ACROSS_API = 'https://app.across.to/api';

/** The market chain and the ingress chain. `MoonaBaseIngress` requires `destinationChain == 4663` and `block.chainid == 8453`. */
export const RH_CHAIN_ID = 4663n;
export const BASE_CHAIN_ID = 8453n;

const BPS = 10_000n;
const UINT32_MAX = 0xffff_ffffn;
const UINT64_MAX = 0xffff_ffff_ffff_ffffn;

/** `EndpointV2.quote`: the interface `MoonaLayerZeroAdapter` itself declares (`IMoonaLayerZeroEndpoint.quote`). */
export const endpointQuoteAbi = [
  {
    type: 'function', name: 'quote', stateMutability: 'view',
    inputs: [
      {
        type: 'tuple', name: 'params',
        components: [
          { name: 'dstEid', type: 'uint32' }, { name: 'receiver', type: 'bytes32' }, { name: 'message', type: 'bytes' },
          { name: 'options', type: 'bytes' }, { name: 'payInLzToken', type: 'bool' },
        ],
      },
      { name: 'sender', type: 'address' },
    ],
    outputs: [{
      type: 'tuple', name: 'fee',
      components: [{ name: 'nativeFee', type: 'uint256' }, { name: 'lzTokenFee', type: 'uint256' }],
    }],
  },
] as const;

/** Two public views of the Across SpokePool (read on the Base pool; not part of MOONA's ABIs). */
export const spokePoolBuffersAbi = [
  { type: 'function', name: 'fillDeadlineBuffer', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint32' }] },
  { type: 'function', name: 'depositQuoteTimeBuffer', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint32' }] },
] as const;

/** The reads a plan uses, as a client exposes them. A viem `PublicClient` fits it (cast once at the call site). */
export interface IngressReader {
  getChainId(): Promise<number>;
  getBlock(args: { blockTag: 'latest' }): Promise<{ readonly timestamp: bigint }>;
  getBytecode(args: { address: Address }): Promise<Hex | undefined>;
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
}

/** `MoonaBaseIngress.Payment`, in the ABI's own types (`expiry` is uint64, `fillDeadline` uint32). */
export interface Payment {
  readonly principal: bigint;
  readonly fundingInput: bigint;
  readonly messagingFee: bigint;
  readonly executionBudget: bigint;
  readonly executionReward: bigint;
  readonly maximumTotal: bigint;
  readonly expiry: bigint;
  readonly fillDeadline: number;
  readonly executor: Address;
}

/** Everything read from the chains for one plan. */
export interface IngressState {
  readonly chainId: number;
  readonly ingress: Address;
  readonly receiver: Address;
  readonly factory: Address;
  readonly destinationChain: bigint;
  readonly localChain: bigint;
  readonly configurationValid: boolean;
  readonly deliveryValue: bigint;
  readonly enforcedOptions: Hex;
  readonly endpoint: Address;
  readonly peerEid: number;
  readonly peer: Hex;
  /** `ingress.nonces(creator)` at the read: the nonce the next request of this creator takes. */
  readonly nonce: bigint;
  /** Base's latest block timestamp: the clock the contracts judge `expiry` and `fillDeadline` by. */
  readonly baseNow: bigint;
  readonly fillDeadlineBuffer: number;
  readonly depositQuoteTimeBuffer: number;
  readonly sourcePool: Address;
  readonly destinationPool: Address;
  readonly inputWETH: Address;
  readonly outputWETH: Address;
  readonly creatorCode: Hex | undefined;
}

const asAddress = (value: unknown): Address => value as Address;
const asBigint = (value: unknown): bigint => value as bigint;

/**
 * Public reads only: the ingress and its funding adapter, the SpokePool's two buffers, the creator's nonce and code, and
 * Base's latest block time. `spokePool` is the registry's `acrossSpokePool` for Base; it must be the pool the adapter deposits into.
 */
export async function readIngressState(client: IngressReader, ingress: Address, creator: Address, spokePool: Address): Promise<IngressState> {
  const read = (address: Address, abi: readonly unknown[], functionName: string, args?: readonly unknown[]) =>
    client.readContract({ address, abi, functionName, ...(args ? { args } : {}) });
  const own = (functionName: string, args?: readonly unknown[]) => read(ingress, moonaBaseIngressAbi, functionName, args);
  const [chainId, block, creatorCode, receiver, factory, destinationChain, localChain, configurationValid, deliveryValue,
    enforcedOptions, endpoint, peerEid, peer, nonce, fundingAdapter, fillDeadlineBuffer, depositQuoteTimeBuffer] = await Promise.all([
    client.getChainId(), client.getBlock({ blockTag: 'latest' }), client.getBytecode({ address: creator }),
    own('receiver'), own('factory'), own('destinationChain'), own('localChain'), own('configurationValid'), own('deliveryValue'),
    own('enforcedOptions'), own('endpoint'), own('peerEid'), own('peer'), own('nonces', [creator]), own('fundingAdapter'),
    read(spokePool, spokePoolBuffersAbi, 'fillDeadlineBuffer'), read(spokePool, spokePoolBuffersAbi, 'depositQuoteTimeBuffer'),
  ]);
  const adapter = asAddress(fundingAdapter);
  const [sourcePool, destinationPool, inputWETH, outputWETH] = await Promise.all([
    read(adapter, moonaAcrossV3AdapterAbi, 'sourcePool'), read(adapter, moonaAcrossV3AdapterAbi, 'destinationPool'),
    read(adapter, moonaAcrossV3AdapterAbi, 'inputWETH'), read(adapter, moonaAcrossV3AdapterAbi, 'outputWETH'),
  ]);
  return Object.freeze({
    chainId, ingress, receiver: asAddress(receiver), factory: asAddress(factory), destinationChain: asBigint(destinationChain),
    localChain: asBigint(localChain), configurationValid: configurationValid as boolean, deliveryValue: asBigint(deliveryValue),
    enforcedOptions: enforcedOptions as Hex, endpoint: asAddress(endpoint), peerEid: Number(peerEid), peer: peer as Hex,
    nonce: asBigint(nonce), baseNow: block.timestamp, fillDeadlineBuffer: Number(fillDeadlineBuffer),
    depositQuoteTimeBuffer: Number(depositQuoteTimeBuffer), sourcePool: asAddress(sourcePool), destinationPool: asAddress(destinationPool),
    inputWETH: asAddress(inputWETH), outputWETH: asAddress(outputWETH), creatorCode,
  });
}

/**
 * `MoonaBaseIngress._isKeyControlled`: an account with no code, or whose code is exactly one EIP-7702 designator,
 * `0xef0100 || implementation` (23 bytes).
 */
export function isKeyControlledCode(code: Hex | undefined): boolean {
  return !code || code === '0x' || /^0xef0100[0-9a-f]{40}$/i.test(code);
}

/**
 * The Across fill deadline and the request expiry, on Base's clock. The window is the smallest of the policy's and Across's two
 * on-chain limits: the pool refuses a deposit whose fill deadline is more than `fillDeadlineBuffer` after its block and one whose
 * quote timestamp is more than `depositQuoteTimeBuffer` before it (the quote timestamp used here is Base's block time).
 * A window not longer than the plan age leaves no time to send, so it has no price.
 */
export function ingressWindow(baseNow: bigint, state: Pick<IngressState, 'fillDeadlineBuffer' | 'depositQuoteTimeBuffer'>, policy: IngressPolicy = EXAMPLE_POLICY): {
  readonly fillDeadline: bigint;
  readonly expiry: bigint;
} {
  const window = Math.min(policy.fillWindowSeconds, state.fillDeadlineBuffer, state.depositQuoteTimeBuffer);
  if (!Number.isSafeInteger(window) || window <= policy.planMaxAgeSeconds) throw new Error('the fill window is not longer than the plan age');
  if (!Number.isSafeInteger(policy.expiryMarginSeconds) || policy.expiryMarginSeconds <= 0) throw new Error('invalid expiry margin');
  const fillDeadline = baseNow + BigInt(window);
  if (fillDeadline > UINT32_MAX) throw new Error('the fill deadline does not fit uint32');
  return Object.freeze({ fillDeadline, expiry: fillDeadline + BigInt(policy.expiryMarginSeconds) });
}

/** The request as `MoonaBaseIngress.create` / `.buy` will construct it from the same inputs, field for field. */
export function buildRequest(input: {
  readonly state: IngressState;
  readonly creator: Address;
  readonly executor: Address;
  readonly principal: bigint;
  readonly expiry: bigint;
  readonly launch?: XLaunchRequest;
  readonly buy?: { readonly token: Address; readonly minOut: bigint };
}): XRequest {
  const { state, creator } = input;
  const emptyLaunch: XLaunchRequest = {
    name: '', symbol: '', metadataURI: '', metadataHash: `0x${'00'.repeat(32)}`, creatorTaxBps: 0n, allocationBps: 0n,
    userSalt: `0x${'00'.repeat(32)}`, anchorMetadata: false,
  };
  return {
    sourceChain: BigInt(state.chainId),
    ingress: state.ingress,
    destinationChain: state.destinationChain,
    receiver: state.receiver,
    factory: state.factory,
    creator,
    nonce: state.nonce,
    principal: input.principal,
    // The ingress requires executionBudget == deliveryValue and executionReward <= executionBudget; both take the budget.
    executionBudget: state.deliveryValue,
    executionReward: state.deliveryValue,
    expiry: input.expiry,
    executor: input.executor,
    launch: input.launch ?? emptyLaunch,
    action: input.launch ? Action.CREATE : Action.BUY,
    refundTo: creator,
    buy: input.buy ? { token: input.buy.token, minOut: input.buy.minOut, recipient: creator } : { token: zeroAddress, minOut: 0n, recipient: zeroAddress },
  };
}

/** The arguments of `EndpointV2.quote` for the exact AUTHORIZE message the ingress will dispatch (`MoonaLayerZeroAdapter._dispatch`). */
export function authorizeQuoteArgs(state: IngressState, request: XRequest) {
  return [
    { dstEid: state.peerEid, receiver: state.peer, message: authMessage(request, AUTHORIZE), options: state.enforcedOptions, payInLzToken: false },
    state.ingress,
  ] as const;
}

/**
 * The LayerZero fee, which `MoonaBaseIngress` requires `messagingFee` to equal to the wei. A ZRO-denominated component is refused:
 * `_dispatch` reverts unless `lzTokenFee == 0`.
 */
export async function readMessagingFee(client: IngressReader, state: IngressState, request: XRequest): Promise<bigint> {
  const fee = (await client.readContract({
    address: state.endpoint, abi: endpointQuoteAbi, functionName: 'quote', args: authorizeQuoteArgs(state, request),
  })) as { readonly nativeFee: bigint; readonly lzTokenFee: bigint };
  if (fee.lzTokenFee !== 0n) throw new Error('the LayerZero endpoint quoted a ZRO fee component; MoonaBaseIngress reverts InvalidMessage for it');
  if (fee.nativeFee <= 0n) throw new Error('the LayerZero endpoint quoted no native fee');
  return fee.nativeFee;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Across: the public suggested-fees quote for the deposit the ingress will make.
// ---------------------------------------------------------------------------------------------------------------------------

/** The route the quote must be for: the ingress's own funding adapter's tokens and pools. */
export interface AcrossRoute {
  readonly originChainId: number;
  readonly destinationChainId: number;
  readonly inputToken: Address;
  readonly outputToken: Address;
  readonly originSpokePool: Address;
  readonly destinationSpokePool: Address;
}

export function acrossRouteOf(state: IngressState): AcrossRoute {
  return {
    originChainId: state.chainId, destinationChainId: Number(state.destinationChain), inputToken: state.inputWETH, outputToken: state.outputWETH,
    originSpokePool: state.sourcePool, destinationSpokePool: state.destinationPool,
  };
}

/**
 * `GET <api>/suggested-fees`, for the principal, the receiver as recipient and the request's own Across message: Across prices the
 * fill a relayer will make, which runs that message on the receiver.
 */
export function acrossFeesUrl(api: string, route: AcrossRoute, input: { readonly amount: bigint; readonly recipient: Address; readonly message: Hex }): string {
  const query = new URLSearchParams([
    ['inputToken', route.inputToken], ['outputToken', route.outputToken],
    ['originChainId', String(route.originChainId)], ['destinationChainId', String(route.destinationChainId)],
    ['amount', input.amount.toString()], ['recipient', input.recipient], ['message', input.message],
  ]);
  return `${api.replace(/\/+$/, '')}/suggested-fees?${query.toString()}`;
}

export interface AcrossQuote {
  /** The most Across says delivering `amount` costs: the larger of its total and the sum of its parts. */
  readonly fee: bigint;
  readonly amount: bigint;
  readonly timestamp: bigint;
  readonly minDeposit: bigint;
  readonly maxDeposit: bigint;
  /** `limits.maxDepositInstant`: the most relayers fill at once. */
  readonly maxDepositInstant: bigint;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const uint = (value: unknown): bigint | null => (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && value.length <= 78 ? BigInt(value) : null);
const sameAddress = (value: unknown, expected: Address): boolean =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && isAddressEqual(value as Address, expected);
const tokenIs = (value: unknown, address: Address, chainId: number): boolean => isRecord(value) && sameAddress(value.address, address) && value.chainId === chainId;
const totalOf = (body: Record<string, unknown>, key: string): bigint | null => (isRecord(body[key]) ? uint((body[key] as Record<string, unknown>).total) : null);

/**
 * One `suggested-fees` answer as a quote, or an error saying why it is not one. Every figure is a canonical decimal string checked
 * against the others (the parts against the total, the output against the amount), the route must be the ingress's own, and the
 * answer must state what relayers fill at once. `baseNow` is Base's block time; Across's `timestamp` is behind the clock by design,
 * so it is bounded by `maxLagSeconds`, not by the plan age.
 */
export function parseSuggestedFees(status: number, body: unknown, expected: AcrossRoute & { readonly amount: bigint }, baseNow: bigint, maxLagSeconds: number): AcrossQuote {
  if (status === 400) {
    if (isRecord(body) && body.code === 'AMOUNT_TOO_LOW') throw new Error('Across: the amount is below the route minimum');
    if (isRecord(body) && body.code === 'AMOUNT_TOO_HIGH') throw new Error('Across: the amount is above what the route can carry');
    throw new Error('Across answered HTTP 400');
  }
  if (status !== 200) throw new Error(`Across answered HTTP ${status}`);
  if (!isRecord(body)) throw new Error('Across answered something that is not an object');
  if (body.isAmountTooLow === true) throw new Error('Across: the amount is below the route minimum');
  if (body.isAmountTooLow !== false) throw new Error('Across answer: isAmountTooLow is missing');
  if (!tokenIs(body.inputToken, expected.inputToken, expected.originChainId) || !tokenIs(body.outputToken, expected.outputToken, expected.destinationChainId)) {
    throw new Error('Across answer is for another route (tokens)');
  }
  if (!sameAddress(body.spokePoolAddress, expected.originSpokePool) || !sameAddress(body.destinationSpokePoolAddress, expected.destinationSpokePool)) {
    throw new Error('Across answer is for other SpokePools');
  }
  const total = totalOf(body, 'totalRelayFee');
  const capital = totalOf(body, 'relayerCapitalFee');
  const gas = totalOf(body, 'relayerGasFee');
  const lp = totalOf(body, 'lpFee');
  const output = uint(body.outputAmount);
  const timestamp = uint(body.timestamp);
  const limits = body.limits;
  const minDeposit = isRecord(limits) ? uint(limits.minDeposit) : null;
  const maxDeposit = isRecord(limits) ? uint(limits.maxDeposit) : null;
  const maxDepositInstant = isRecord(limits) ? uint(limits.maxDepositInstant) : null;
  if (total === null || capital === null || gas === null || lp === null || output === null || timestamp === null
    || minDeposit === null || maxDeposit === null || maxDepositInstant === null) throw new Error('Across answer: a figure is missing or malformed');
  if (minDeposit > maxDeposit) throw new Error('Across answer: inverted limits');
  const parts = capital + gas + lp;
  const fee = total > parts ? total : parts;
  if (fee >= expected.amount) throw new Error('Across: the fee is not below the amount, so it is too small for the route');
  if (fee <= 0n) throw new Error('Across quoted a zero fee: not a price for a fill that runs a message');
  if (output + total !== expected.amount) throw new Error('Across answer: output plus fee is not the amount');
  if (timestamp < baseNow - BigInt(maxLagSeconds)) throw new Error('Across answer: its timestamp is older than the lag bound');
  if (timestamp > baseNow + 60n) throw new Error('Across answer: its timestamp is ahead of Base');
  if (expected.amount < minDeposit) throw new Error('Across: the amount is below the route minimum');
  if (expected.amount > maxDeposit) throw new Error('Across: the amount is above the route maximum');
  if (expected.amount > maxDepositInstant) throw new Error('Across: the amount is above what relayers fill at once');
  return Object.freeze({ fee, amount: expected.amount, timestamp, minDeposit, maxDeposit, maxDepositInstant });
}

/** ceil(fee * (10000 + marginBps) / 10000): a margin on top of a fee, rounded up so a relayer is never a wei short. */
export function feeWithMargin(fee: bigint, marginBps: number): bigint {
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps > 10_000 || fee < 0n) throw new Error('invalid fee margin');
  return (fee * (BPS + BigInt(marginBps)) + BPS - 1n) / BPS;
}

/**
 * What a Base CREATE or BUY pays the relayer: `fundingInput - principal`. The ingress fixes the deposit's OUTPUT to the principal
 * (`MoonaAcrossV3Adapter`: `inputAmount = msg.value`, `outputAmount = r.principal`) while Across quotes a fee for an INPUT amount.
 * The quote is asked for the principal; the deposit is the principal plus the fee, slightly more. Solving
 * `input - quote * input / principal = principal` gives the fee that covers that deposit, `quote * principal / (principal - quote)`,
 * rounded up, and the policy margin is added on top. All of it is paid to the relayer.
 */
export function ingressRelayFee(quote: Pick<AcrossQuote, 'fee' | 'amount'>, principal: bigint, marginBps: number): bigint {
  if (principal <= 0n || quote.amount !== principal || quote.fee <= 0n || quote.fee >= principal) throw new Error('no relay fee from this quote');
  const covering = (quote.fee * principal + (principal - quote.fee) - 1n) / (principal - quote.fee);
  return feeWithMargin(covering, marginBps);
}

/** `abi.encode(MoonaAcrossV3Adapter.Quote(uint32 timestamp, uint32 deadline))`, with Base's block time as the quote timestamp. */
export function encodeAcrossQuote(timestamp: bigint, deadline: bigint): Hex {
  if (timestamp > UINT32_MAX || deadline > UINT32_MAX) throw new Error('the quote does not fit uint32');
  return encodeAbiParameters([{ type: 'uint32' }, { type: 'uint32' }], [Number(timestamp), Number(deadline)]);
}

/** `MoonaBaseIngress.Payment` and the `quote` bytes, from what was read and quoted. */
export function priceIngress(input: {
  readonly principal: bigint;
  readonly messagingFee: bigint;
  readonly executor: Address;
  readonly state: IngressState;
  readonly window: { readonly fillDeadline: bigint; readonly expiry: bigint };
  readonly acrossQuote: AcrossQuote;
  readonly policy?: IngressPolicy;
}): { readonly payment: Payment; readonly quote: Hex; readonly relayFee: bigint } {
  const policy = input.policy ?? EXAMPLE_POLICY;
  const relayFee = ingressRelayFee(input.acrossQuote, input.principal, policy.relayFeeMarginBps);
  const fundingInput = input.principal + relayFee;
  // The pool fills what relayers hold at once: the DEPOSIT (principal plus fee) must fit, not only the amount quoted.
  const fillable = input.acrossQuote.maxDepositInstant < input.acrossQuote.maxDeposit ? input.acrossQuote.maxDepositInstant : input.acrossQuote.maxDeposit;
  if (fundingInput > fillable) throw new Error('Across: the deposit (principal plus relay fee) is above what relayers fill at once');
  const payment: Payment = {
    principal: input.principal,
    fundingInput,
    messagingFee: input.messagingFee,
    executionBudget: input.state.deliveryValue,
    executionReward: input.state.deliveryValue,
    // The ingress requires msg.value == fundingInput + messagingFee <= maximumTotal; equality leaves no slack to overpay.
    maximumTotal: fundingInput + input.messagingFee,
    expiry: input.window.expiry,
    fillDeadline: Number(input.window.fillDeadline),
    executor: input.executor,
  };
  return { payment, quote: encodeAcrossQuote(input.state.baseNow, input.window.fillDeadline), relayFee };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The contract rules the builders enforce.
// ---------------------------------------------------------------------------------------------------------------------------

export interface IngressRuleInput {
  readonly action: 'create' | 'buy';
  readonly payment: Payment;
  readonly quote: Hex;
  readonly options: Hex;
  /** The value the transaction would carry. */
  readonly value: bigint;
  /** The account that would send it. */
  readonly sender: Address;
  readonly state: Pick<IngressState, 'chainId' | 'localChain' | 'destinationChain' | 'deliveryValue' | 'enforcedOptions' | 'baseNow' | 'creatorCode'>;
  readonly launch?: Pick<XLaunchRequest, 'anchorMetadata'>;
  readonly token?: Address;
}

/**
 * Every input the contracts would refuse, each with the rule it mirrors. Returns the violations (empty when none). The checks are
 * those of `MoonaBaseIngress.create` / `.buy` (revert `InvalidRequest`), `MoonaAcrossV3Adapter.deposit` (revert `InvalidDeposit`)
 * and `MoonaLayerZeroAdapter._dispatch` (revert `InvalidMessage`), against Base's clock (`state.baseNow`).
 *
 * Not checkable here: `msg.sender == tx.origin` (the account must send the transaction itself: no smart-contract wallet, relayer,
 * or gas sponsor), and that `messagingFee` equals the endpoint's quote at inclusion time.
 */
export function ingressRuleViolations(input: IngressRuleInput): string[] {
  const { payment: p, state } = input;
  const out: string[] = [];
  const name = input.action === 'create' ? 'MoonaBaseIngress.create' : 'MoonaBaseIngress.buy';
  if (!isKeyControlledCode(state.creatorCode)) out.push(`${name}: the sender must have no code or exactly one EIP-7702 designator (_isKeyControlled)`);
  if (input.action === 'create' && input.launch?.anchorMetadata !== true) out.push('MoonaBaseIngress.create: launch.anchorMetadata must be true');
  if (input.action === 'buy' && (!input.token || isAddressEqual(input.token, zeroAddress))) out.push('MoonaBaseIngress.buy: token must not be the zero address');
  if (p.principal === 0n) out.push(`${name}: payment.principal must not be zero`);
  if (isAddressEqual(p.executor, zeroAddress)) out.push(`${name}: payment.executor must not be the zero address`);
  if (p.fundingInput < p.principal) out.push(`${name}: payment.fundingInput must be at least payment.principal`);
  if (p.executionReward > p.executionBudget) out.push(`${name}: payment.executionReward must not exceed payment.executionBudget`);
  if (p.executionBudget !== state.deliveryValue) out.push(`${name}: payment.executionBudget must equal the ingress's deliveryValue() (${state.deliveryValue})`);
  if (p.expiry <= state.baseNow) out.push(`${name}: payment.expiry must be after the current Base block time`);
  if (BigInt(p.fillDeadline) <= state.baseNow) out.push(`${name}: payment.fillDeadline must be after the current Base block time`);
  if (BigInt(p.fillDeadline) > p.expiry) out.push(`${name}: payment.fillDeadline must not be after payment.expiry`);
  if (BigInt(state.chainId) !== state.localChain) out.push(`${name}: the RPC serves chain ${state.chainId}, the ingress was deployed on chain ${state.localChain}`);
  if (state.destinationChain !== RH_CHAIN_ID) out.push(`the ingress names destination chain ${state.destinationChain}, not ${RH_CHAIN_ID}`);
  if (input.value > p.maximumTotal) out.push(`${name}: the value must not exceed payment.maximumTotal`);
  if (input.value !== p.fundingInput + p.messagingFee) out.push(`${name}: the value must equal payment.fundingInput + payment.messagingFee`);
  if (p.expiry > UINT64_MAX) out.push('payment.expiry does not fit uint64 (the ABI type)');
  if (!Number.isInteger(p.fillDeadline) || p.fillDeadline < 0 || BigInt(p.fillDeadline) > UINT32_MAX) out.push('payment.fillDeadline does not fit uint32 (the ABI type)');
  if (input.options.toLowerCase() !== state.enforcedOptions.toLowerCase()) out.push('MoonaLayerZeroAdapter._dispatch: options must be byte-identical to the ingress enforcedOptions()');
  try {
    const [, deadline] = decodeAbiParameters([{ type: 'uint32' }, { type: 'uint32' }], input.quote);
    if (BigInt(deadline) <= state.baseNow) out.push('MoonaAcrossV3Adapter.deposit: quote.deadline must be after the current Base block time');
    if (BigInt(deadline) > p.expiry) out.push('MoonaAcrossV3Adapter.deposit: quote.deadline must not be after payment.expiry');
    if (BigInt(deadline) !== BigInt(p.fillDeadline)) out.push(`${name}: the ticket's fill deadline (quote.deadline) must equal payment.fillDeadline`);
  } catch {
    out.push('MoonaAcrossV3Adapter.deposit: quote must be abi.encode(uint32 timestamp, uint32 deadline)');
  }
  return out;
}

export class IngressRuleError extends Error {
  readonly violations: readonly string[];
  constructor(violations: readonly string[]) {
    super(`refusing to build: the contracts would revert (InvalidRequest, InvalidDeposit or InvalidMessage):\n  - ${violations.join('\n  - ')}`);
    this.name = 'IngressRuleError';
    this.violations = violations;
  }
}

export function assertIngressRules(input: IngressRuleInput): void {
  const violations = ingressRuleViolations(input);
  if (violations.length) throw new IngressRuleError(violations);
}

// ---------------------------------------------------------------------------------------------------------------------------
// One plan, end to end.
// ---------------------------------------------------------------------------------------------------------------------------

export interface IngressPlan {
  readonly state: IngressState;
  readonly request: XRequest;
  readonly payment: Payment;
  readonly quote: Hex;
  readonly options: Hex;
  readonly relayFee: bigint;
  readonly acrossQuote: AcrossQuote;
  /** What the transaction must carry: `fundingInput + messagingFee`. */
  readonly value: bigint;
  /** The request's commitment if the creator's nonce is unchanged when the transaction lands. */
  readonly commitment: Hex;
  /** Base block time the plan was priced at, and the time after which this example says to build a new one. */
  readonly pricedAtBaseTimestamp: bigint;
  readonly sendBeforeBaseTimestamp: bigint;
}

export interface IngressPlanInput {
  readonly client: IngressReader;
  readonly fetchFn: typeof fetch;
  readonly ingress: Address;
  /** The registry's `acrossSpokePool` for Base: it must be the pool the ingress's funding adapter deposits into. */
  readonly spokePool: Address;
  readonly creator: Address;
  readonly executor: Address;
  readonly principal: bigint;
  /** Optional cap on `fundingInput + messagingFee`, the most the account will pay. */
  readonly maximumWalletValue?: bigint;
  readonly launch?: XLaunchRequest;
  readonly buy?: { readonly token: Address; readonly minOut: bigint };
  readonly acrossApi?: string;
  readonly acrossApiKey?: string;
  readonly policy?: IngressPolicy;
}

/** Reads, quotes and prices one Base CREATE or BUY. Nothing is sent. */
export async function planIngress(input: IngressPlanInput): Promise<IngressPlan> {
  const policy = input.policy ?? EXAMPLE_POLICY;
  const state = await readIngressState(input.client, input.ingress, input.creator, input.spokePool);
  if (!state.configurationValid) throw new Error('the ingress reports configurationValid() == false: its LayerZero configuration is not the sealed one');
  if (!isAddressEqual(state.sourcePool, input.spokePool)) throw new Error('the funding adapter deposits into another SpokePool than the registry lists');
  if (state.chainId !== Number(BASE_CHAIN_ID) || BigInt(state.chainId) !== state.localChain) throw new Error(`the RPC serves chain ${state.chainId}, not Base (${BASE_CHAIN_ID})`);
  const window = ingressWindow(state.baseNow, state, policy);
  const request = buildRequest({
    state, creator: input.creator, executor: input.executor, principal: input.principal, expiry: window.expiry,
    ...(input.launch ? { launch: input.launch } : {}), ...(input.buy ? { buy: input.buy } : {}),
  });
  const messagingFee = await readMessagingFee(input.client, state, request);
  if (input.maximumWalletValue !== undefined && input.principal + messagingFee > input.maximumWalletValue) throw new Error('the principal and the messaging fee alone exceed the wallet cap');
  const route = acrossRouteOf(state);
  const url = acrossFeesUrl(input.acrossApi ?? DEFAULT_ACROSS_API, route, { amount: input.principal, recipient: state.receiver, message: requestMessage(request) });
  const response = await input.fetchFn(url, {
    headers: { accept: 'application/json', ...(input.acrossApiKey ? { authorization: `Bearer ${input.acrossApiKey}` } : {}) },
    redirect: 'error',
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const acrossQuote = parseSuggestedFees(response.status, body, { ...route, amount: input.principal }, state.baseNow, policy.quoteTimestampMaxLagSeconds);
  const priced = priceIngress({ principal: input.principal, messagingFee, executor: input.executor, state, window, acrossQuote, policy });
  const value = priced.payment.fundingInput + priced.payment.messagingFee;
  if (input.maximumWalletValue !== undefined && value > input.maximumWalletValue) throw new Error(`the cost ${value} wei is above the wallet cap ${input.maximumWalletValue} wei`);
  return Object.freeze({
    state, request, payment: priced.payment, quote: priced.quote, options: state.enforcedOptions, relayFee: priced.relayFee, acrossQuote,
    value, commitment: commitment(request), pricedAtBaseTimestamp: state.baseNow, sendBeforeBaseTimestamp: state.baseNow + BigInt(policy.planMaxAgeSeconds),
  });
}
