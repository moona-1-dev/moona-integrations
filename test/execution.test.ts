/**
 * Independent execution and recovery (`examples/_shared/execution-rules.ts`, `_shared/execution-io.ts`, examples 10 to 13), offline:
 * fixtures and fake chain clients, no network. The addresses and amounts are placeholders; keys are generated at run time and none
 * is stored. Each rule asserted here is read from the protocol's contracts at the recorded commit (see docs/11-independent-execution.md).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { concat, decodeFunctionData, encodeErrorResult, getAddress, keccak256, toHex, type Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { moonaIntentRouterAbi } from '../abis/MoonaIntentRouter.ts';
import { moonaRefundEscrowAbi } from '../abis/MoonaRefundEscrow.ts';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { settleRequest, type ReceiverReader } from '../examples/10-settle-request.ts';
import { buildSellIntent, nonceExecutor, sellNonce, signSellIntent } from '../examples/09-base-sell-sign.ts';
import { cancelCall, checkExecuteSell, executeSellCall, parseSellIntent, requireSignature, type SellReader } from '../examples/11-execute-sell.ts';
import { recoverOriginLeg, type EscrowReader } from '../examples/12-recover-origin-leg.ts';
import { checkRedelivery, type RedeliveryReader } from '../examples/13-redeliver-authorization.ts';
import {
  assessReceiver, assessRedelivery, bindingFloor, escrowActions, invalidationFor, originCosts, sellExecutionViolations, sellReturnWorstCase, sellSubmitter,
  type ReceiverRequestView, type ReceiverStateView, type SellExecutionFacts,
} from '../examples/_shared/execution-rules.ts';
import {
  authorizationPackets, describeRevert, endpointV2Abi, lzReceiveCall, payloadHashOf, selectMarketVersion, simulate, type SimulationClient,
} from '../examples/_shared/execution-io.ts';
import { RegistryNotPopulatedError, requireIngress, requireVersions, type MoonaVersion } from '../examples/_shared/registry.ts';
import { XCHAIN_GOLDEN } from '../fixtures/core-test-data.ts';
import { SELL_INTENT_VECTOR as V } from '../fixtures/sell-intent-vector.ts';
import { Action, AUTHORIZE, CANCEL, Terminal, addressWord, authMessage, commitment, decodePacket, type XRequest } from '../vendor/core/codec.ts';
import { makeLog, notDeployedRegistry } from './helpers.ts';

const addr = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, '0')}`);
const BUYER = addr(0xd4);
const EXECUTOR = addr(0xf6);
const STRANGER = addr(0x99);
const ZERO32 = `0x${'00'.repeat(32)}` as Hex;
const C = XCHAIN_GOLDEN.createHashes.commitment;
const EXPIRY = 1_800_000_000n;

const state = (over: Partial<ReceiverStateView> = {}): ReceiverStateView => ({
  commitment: C, authenticated: true, terminal: Terminal.OPEN, creditedPrincipal: 1_000n, refundable: 0n, budget: 0n, nativeRefunds: 0n, ...over,
});
const buyRequest = (over: Partial<ReceiverRequestView> = {}): ReceiverRequestView => ({
  action: Action.BUY, creator: BUYER, executor: EXECUTOR, refundTo: BUYER, principal: 1_000n, executionReward: 0n, expiry: EXPIRY, ...over,
});
const createRequest = (over: Partial<ReceiverRequestView> = {}) => buyRequest({ action: Action.CREATE, ...over });
const NOW = EXPIRY - 1_000n;

// ---------------------------------------------------------------------------------------------------------------------------
// Receiver: who may do what, and when.
// ---------------------------------------------------------------------------------------------------------------------------

test('a CREATE that is authorized and funded may be executed by anyone, the named executor included or not', () => {
  for (const caller of [BUYER, EXECUTOR, STRANGER]) {
    const a = assessReceiver(state(), createRequest(), caller, NOW);
    assert.deepEqual(a.permitted, ['try-create'], caller);
    assert.deepEqual(a.waitingFor, []);
  }
});

test('a BUY may be executed only by the executor named in the commitment or by the buyer; a stranger gets WrongExecutor', () => {
  assert.deepEqual(assessReceiver(state(), buyRequest(), EXECUTOR, NOW).permitted, ['try-buy']);
  assert.deepEqual(assessReceiver(state(), buyRequest(), BUYER, NOW).permitted, ['try-buy']);
  const stranger = assessReceiver(state(), buyRequest(), STRANGER, NOW);
  assert.deepEqual(stranger.permitted, []);
  const blocked = stranger.blocked.find((entry) => entry.action === 'try-buy');
  assert.match(blocked?.rule ?? '', /^WrongExecutor/);
  assert.ok(blocked?.rule.includes(EXECUTOR) && blocked.rule.includes(BUYER));
});

test('the entry point must match the action: a BUY is not executed through tryCreate and a CREATE not through tryBuy', () => {
  const buy = assessReceiver(state(), buyRequest(), BUYER, NOW);
  assert.ok(buy.blocked.some((entry) => entry.action === 'try-create' && /InvalidTransition/.test(entry.rule)));
  const create = assessReceiver(state(), createRequest(), BUYER, NOW);
  assert.ok(create.blocked.some((entry) => entry.action === 'try-buy' && /InvalidTransition/.test(entry.rule)));
});

test('each missing leg blocks execution and is named: authorization and funding arrive in either order', () => {
  const noAuth = assessReceiver(state({ authenticated: false }), buyRequest(), BUYER, NOW);
  assert.deepEqual(noAuth.waitingFor, ['authorization']);
  assert.match(noAuth.blocked.find((b) => b.action === 'try-buy')?.rule ?? '', /^NotAuthenticated/);
  const noFunds = assessReceiver(state({ creditedPrincipal: 0n }), buyRequest(), BUYER, NOW);
  assert.deepEqual(noFunds.waitingFor, ['funding']);
  const neither = assessReceiver(state({ authenticated: false, creditedPrincipal: 0n }), createRequest(), BUYER, NOW);
  assert.deepEqual(neither.waitingFor, ['authorization', 'funding']);
  // a credit below the principal never happens on chain (the fill is refused), but the rule is equality: do not accept less
  assert.deepEqual(assessReceiver(state({ creditedPrincipal: 999n }), buyRequest(), BUYER, NOW).permitted, []);
});

test('execution needs now < expiry; from expiry an open, funded request is refundable by anyone and execution is refused', () => {
  const last = assessReceiver(state(), buyRequest(), BUYER, EXPIRY - 1n);
  assert.deepEqual(last.permitted, ['try-buy']);
  const at = assessReceiver(state(), buyRequest(), STRANGER, EXPIRY);
  assert.equal(at.expired, true);
  assert.deepEqual(at.permitted, ['try-refund'], 'a stranger may mature the refund; it is paid to refundTo, never to the caller');
  assert.equal(at.paidTo, BUYER);
  assert.deepEqual(at.waitingFor, []);
  assert.ok(at.blocked.some((entry) => entry.action === 'try-buy' && /expired/.test(entry.rule)));
});

test('before expiry an open request has nothing to refund, whoever calls', () => {
  const a = assessReceiver(state(), buyRequest(), BUYER, NOW);
  assert.ok(!a.permitted.includes('try-refund'));
  assert.ok(a.blocked.some((entry) => entry.action === 'try-refund'));
});

test('a refund is also open once the request ended by a cancel, and for duplicate or late funding, with no expiry needed', () => {
  const cancelled = assessReceiver(state({ terminal: Terminal.CANCELLED, creditedPrincipal: 0n, refundable: 1_000n }), buyRequest(), STRANGER, NOW);
  assert.ok(cancelled.permitted.includes('try-refund'));
  const executed = assessReceiver(state({ terminal: Terminal.BOUGHT, creditedPrincipal: 0n, refundable: 25n }), buyRequest(), STRANGER, NOW);
  assert.deepEqual(executed.permitted, ['try-refund'], 'a later refund of a surplus never undoes an executed request');
  const ended = assessReceiver(state({ terminal: Terminal.BOUGHT, creditedPrincipal: 0n }), buyRequest(), BUYER, NOW);
  assert.deepEqual(ended.permitted, []);
});

test('an execution budget below the reward blocks execution; the reward in V1 is zero, so a zero budget executes', () => {
  assert.deepEqual(assessReceiver(state({ budget: 0n }), createRequest({ executionReward: 0n }), STRANGER, NOW).permitted, ['try-create']);
  assert.deepEqual(assessReceiver(state({ budget: 4n }), createRequest({ executionReward: 5n }), STRANGER, NOW).permitted, []);
});

test('claimUnusedBudget returns budget once the request ended or expired, and surplus native value any time; it pays refundTo', () => {
  const live = assessReceiver(state({ budget: 7n }), buyRequest(), STRANGER, NOW);
  assert.ok(!live.permitted.includes('claim-unused-budget'), 'an open request keeps its budget for the executor');
  assert.ok(assessReceiver(state({ budget: 7n }), buyRequest(), STRANGER, EXPIRY).permitted.includes('claim-unused-budget'));
  assert.ok(assessReceiver(state({ budget: 7n, terminal: Terminal.BOUGHT, creditedPrincipal: 0n }), buyRequest(), STRANGER, NOW).permitted.includes('claim-unused-budget'));
  assert.ok(assessReceiver(state({ nativeRefunds: 1n }), buyRequest(), STRANGER, NOW).permitted.includes('claim-unused-budget'));
});

test('a commitment the receiver has recorded nothing under offers nothing', () => {
  const a = assessReceiver(state({ commitment: ZERO32, authenticated: false, creditedPrincipal: 0n }), null, BUYER, NOW);
  assert.equal(a.known, false);
  assert.deepEqual(a.permitted, []);
  assert.equal(a.blocked.length, 4);
});

// ---------------------------------------------------------------------------------------------------------------------------
// Base escrow and LayerZero re-delivery.
// ---------------------------------------------------------------------------------------------------------------------------

test('escrow release needs a block time strictly after the fill deadline; collectDeferredRefund is always callable', () => {
  const at = escrowActions({ now: 1_000n, fillDeadline: 1_000n, balance: 5n });
  assert.equal(at.release.permitted, false, 'at the deadline an Across fill can still land');
  assert.match(at.release.rule, /NotExpired/);
  const after = escrowActions({ now: 1_001n, fillDeadline: 1_000n, balance: 5n });
  assert.deepEqual([after.release.permitted, after.release.movesValue], [true, true]);
  const empty = escrowActions({ now: 1_001n, fillDeadline: 1_000n, balance: 0n });
  assert.deepEqual([empty.release.permitted, empty.release.movesValue], [true, false]);
  assert.equal(empty.collect.permitted, true);
});

test('re-delivery: already delivered, expired, verified, not verified and mismatched are told apart, in that precedence', () => {
  const hash = keccak256('0x01');
  const base = { authenticated: false, guidDelivered: false, expired: false, endpointPayloadHash: hash, packetPayloadHash: hash };
  assert.equal(assessRedelivery(base).state, 'verified-deliverable');
  assert.equal(assessRedelivery({ ...base, authenticated: true }).state, 'already-delivered');
  assert.equal(assessRedelivery({ ...base, guidDelivered: true }).state, 'already-delivered');
  assert.equal(assessRedelivery({ ...base, expired: true }).state, 'moot-expired');
  assert.equal(assessRedelivery({ ...base, expired: true, authenticated: true }).state, 'already-delivered');
  assert.equal(assessRedelivery({ ...base, endpointPayloadHash: ZERO32 }).state, 'not-verified-or-consumed');
  assert.equal(assessRedelivery({ ...base, endpointPayloadHash: keccak256('0x02') }).state, 'payload-mismatch');
});

// ---------------------------------------------------------------------------------------------------------------------------
// SELL.
// ---------------------------------------------------------------------------------------------------------------------------

const SELLER = V.input.seller;
const ROUTER = V.input.router;
const baseIntent = () => buildSellIntent({ ...V.input }).typedData.message;

const facts = (over: Partial<SellExecutionFacts> = {}): SellExecutionFacts => ({
  caller: V.input.executor, intent: baseIntent(), bridgeFee: 10_000_000_000n, chainId: 4663n, now: V.input.marketNow, router: ROUTER,
  routerPayoutChainId: 8453n, bridgeFloor: V.input.bridgeFloor, tokenRouter: ROUTER, launch: { exists: true, token: V.input.token },
  recoveredSigner: SELLER, graduated: false, nonceUsed: false, sellerBalance: V.input.tokensIn, ...over,
});

test('the submitter is the executor in bits 96..255 of the nonce or the seller; an unbound nonce is the seller only', () => {
  const intent = baseIntent();
  assert.equal(sellSubmitter(V.input.executor, intent), 'bound-executor');
  assert.equal(sellSubmitter(SELLER, intent), 'seller');
  assert.equal(sellSubmitter(STRANGER, intent), null);
  const unbound = { ...intent, nonce: 5n };
  assert.equal(nonceExecutor(5n), '0x0000000000000000000000000000000000000000');
  assert.equal(sellSubmitter(V.input.executor, unbound), null);
  assert.equal(sellSubmitter(SELLER, unbound), 'seller');
  // the binding is exactly the upper 160 bits: the low bits never name anyone
  assert.equal(nonceExecutor(sellNonce(STRANGER, 12345n)), STRANGER);
});

test('a well-formed intent passes every check that runs before custody', () => {
  assert.deepEqual(sellExecutionViolations(facts()), []);
  assert.deepEqual(sellExecutionViolations(facts({ caller: SELLER })), []);
});

test('each refusal is named by the contract error it would revert with', () => {
  const cases: [string, Partial<SellExecutionFacts>, string, string][] = [
    ['stranger', { caller: STRANGER }, 'WrongExecutor', 'router-preflight'],
    ['wrong router', { router: addr(0x77) }, 'WrongRouter', 'router-preflight'],
    ['wrong market chain', { chainId: 46630n }, 'WrongMarketChain', 'router-preflight'],
    ['wrong payout chain', { routerPayoutChainId: 1n }, 'WrongPayoutChain', 'router-preflight'],
    ['expired', { now: V.input.deadline + 1n }, 'Expired', 'router-preflight'],
    ['not a launch', { launch: { exists: false, token: V.input.token } }, 'UnknownLaunch', 'router-preflight'],
    ['other token', { launch: { exists: true, token: addr(0x55) } }, 'UnknownLaunch', 'router-preflight'],
    ['no signer', { recoveredSigner: null }, 'BadSignature', 'router-preflight'],
    ['other signer', { recoveredSigner: STRANGER }, 'BadSignature', 'router-preflight'],
    ['fee over the cap', { bridgeFee: V.input.maxBridgeFee + 1n }, 'BridgeFeeTooHigh', 'router-preflight'],
    ['fee eats the floor', { bridgeFee: V.input.maxBridgeFee, intent: { ...baseIntent(), minQuoteOutCurve: V.input.bridgeFloor + V.input.maxBridgeFee - 1n } }, 'BelowBridgeMinimum', 'router-preflight'],
    ['token names another router', { tokenRouter: addr(0x66) }, 'IntentNotRouter', 'token'],
    ['nonce used', { nonceUsed: true }, 'IntentUsed', 'token'],
    ['zero amount', { intent: { ...baseIntent(), tokensIn: 0n } }, 'IntentZeroAmount', 'token'],
    ['not enough tokens', { sellerBalance: V.input.tokensIn - 1n }, 'ERC20InsufficientBalance', 'custody'],
  ];
  for (const [label, over, error, stage] of cases) {
    const violations = sellExecutionViolations(facts(over));
    assert.ok(violations.some((v) => v.error === error && v.stage === stage), `${label}: expected ${error}, got ${JSON.stringify(violations.map((v) => v.error))}`);
  }
});

test('the deadline is inclusive and the venue selects the floor: the pool floor after graduation, the curve floor before', () => {
  assert.deepEqual(sellExecutionViolations(facts({ now: V.input.deadline })), []);
  const intent = { ...baseIntent(), minQuoteOutCurve: 10n ** 18n, minQuoteOutPool: V.input.bridgeFloor - 1n };
  assert.deepEqual(sellExecutionViolations(facts({ intent, graduated: false, bridgeFee: 0n })), []);
  assert.ok(sellExecutionViolations(facts({ intent, graduated: true, bridgeFee: 0n })).some((v) => v.error === 'BelowBridgeMinimum'));
  assert.equal(bindingFloor(intent, true), intent.minQuoteOutPool);
  assert.equal(bindingFloor(intent, false), intent.minQuoteOutCurve);
});

test('the fee boundary: exactly the cap and exactly the floor pass; one wei over either fails', () => {
  const intent = { ...baseIntent(), minQuoteOutCurve: V.input.bridgeFloor + 50n, maxBridgeFee: 50n };
  assert.deepEqual(sellExecutionViolations(facts({ intent, bridgeFee: 50n })), []);
  assert.ok(sellExecutionViolations(facts({ intent, bridgeFee: 51n })).some((v) => v.error === 'BridgeFeeTooHigh'));
  assert.ok(sellExecutionViolations(facts({ intent: { ...intent, maxBridgeFee: 51n, minQuoteOutCurve: V.input.bridgeFloor + 50n }, bridgeFee: 51n })).some((v) => v.error === 'BelowBridgeMinimum'));
  assert.equal(sellReturnWorstCase(intent, false), V.input.bridgeFloor, 'the worst delivery on Base is the floor less the largest fee');
  assert.equal(sellReturnWorstCase({ ...intent, maxBridgeFee: 10n ** 30n }, false), 0n);
});

test('cancelling one nonce sets exactly one bit of its word', () => {
  const nonce = sellNonce(EXECUTOR, 261n);
  assert.deepEqual(invalidationFor(nonce), { word: nonce >> 8n, mask: 1n << 5n });
  const call = cancelCall(V.input.token, nonce);
  const decoded = decodeFunctionData({ abi: moonaTokenAbi, data: call.data });
  assert.equal(decoded.functionName, 'invalidateSellIntentNonces');
  assert.deepEqual(decoded.args, [nonce >> 8n, 1n << 5n]);
  assert.equal(call.value, 0n);
});

test('the intent file must carry exactly the eleven fields, typed', () => {
  const m = baseIntent();
  const file = Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
  assert.deepEqual(parseSellIntent(file), m);
  assert.throws(() => parseSellIntent({ ...file, extra: '1' }), /unknown intent field/);
  assert.throws(() => parseSellIntent({ ...file, tokensIn: '-1' }), /unsigned integer/);
  assert.throws(() => parseSellIntent({ ...file, seller: '0x12' }), /address/);
  const { nonce: _omitted, ...missing } = file;
  assert.throws(() => parseSellIntent(missing), /intent.nonce/);
  assert.throws(() => requireSignature('0x1234'), /65-byte/);
});

test('executeSell calldata is the ABI call with the intent, signature, curve and fee exactly as given', () => {
  const intent = baseIntent();
  const sig = `0x${'ab'.repeat(65)}` as Hex;
  const call = executeSellCall(ROUTER, intent, sig, addr(0xc1), 123n);
  const decoded = decodeFunctionData({ abi: moonaIntentRouterAbi, data: call.data });
  assert.equal(decoded.functionName, 'executeSell');
  const [sent, sentSig, sentCurve, sentFee] = decoded.args as [typeof intent, Hex, Address, bigint];
  assert.deepEqual({ ...sent, seller: sent.seller.toLowerCase(), token: sent.token.toLowerCase(), router: sent.router.toLowerCase() }, { ...intent, seller: intent.seller.toLowerCase(), token: intent.token.toLowerCase(), router: intent.router.toLowerCase() });
  assert.deepEqual([sentSig, sentCurve, sentFee], [sig, addr(0xc1), 123n]);
  assert.equal(call.to, ROUTER);
  assert.equal(call.value, 0n);
});

test('costs: the Across relay fee is fundingInput - principal, the LayerZero fee is paid on top, and funding below principal is refused', () => {
  assert.deepEqual(originCosts({ principal: 1_000n, fundingInput: 1_040n, messagingFee: 70n }), { msgValue: 1_110n, acrossRelayFee: 40n, layerZeroMessagingFee: 70n });
  assert.throws(() => originCosts({ principal: 1_000n, fundingInput: 999n, messagingFee: 1n }), /at least principal/);
});

// ---------------------------------------------------------------------------------------------------------------------------
// The examples, end to end against fake clients.
// ---------------------------------------------------------------------------------------------------------------------------

class FakeRevert extends Error {
  readonly data: Hex;
  constructor(data: Hex) { super('execution reverted'); this.data = data; }
}

function okSimulator(calls: unknown[] = [], gas = 210_000n): SimulationClient {
  return { call: async (a) => { calls.push(a); return { data: '0x' }; }, estimateGas: async () => gas };
}

test('revert data is decoded against the MOONA ABIs to a contract error name, through a nested cause chain', () => {
  const data = encodeErrorResult({ abi: moonaRHReceiverAbi, errorName: 'WrongExecutor', args: [EXECUTOR, STRANGER] });
  assert.equal(describeRevert(new FakeRevert(data)), `WrongExecutor(${EXECUTOR}, ${STRANGER})`);
  const wrapped = Object.assign(new Error('call failed'), { cause: Object.assign(new Error('inner'), { cause: new FakeRevert(data) }) });
  assert.match(describeRevert(wrapped), /^WrongExecutor/);
  assert.equal(describeRevert(new Error('boom\nsecond line')), 'boom');
  assert.match(describeRevert(new FakeRevert('0xdeadbeef')), /^revert data 0xdeadbeef/);
});

test('simulate reports a revert by name, and a success with the node\'s gas estimate; it only ever calls', async () => {
  const revertData = encodeErrorResult({ abi: moonaRefundEscrowAbi, errorName: 'NotExpired' });
  const failing: SimulationClient = { call: async () => { throw new FakeRevert(revertData); }, estimateGas: async () => 1n };
  const tx = { label: 'x', to: addr(1), data: '0x' as Hex, value: 0n };
  assert.deepEqual(await simulate(failing, BUYER, tx), { ok: false, revert: 'NotExpired' });
  const calls: unknown[] = [];
  assert.deepEqual(await simulate(okSimulator(calls, 321n), BUYER, { ...tx, value: 5n }), { ok: true, estimatedGas: 321n });
  assert.deepEqual(calls, [{ account: BUYER, to: addr(1), data: '0x', value: 5n }]);
});

function receiverReader(s: ReceiverStateView, r: ReceiverRequestView | null): ReceiverReader {
  return {
    getBlock: async () => ({ timestamp: NOW }),
    readContract: async ({ functionName }) => {
      switch (functionName) {
        case 'state': return { ...s, received: 0n, refunded: 0n, evidence: ZERO32, curve: addr(0), token: addr(0) };
        case 'request': return r ?? { action: 0, creator: addr(0), executor: addr(0), refundTo: addr(0), principal: 0n, executionReward: 0n, expiry: 0n };
        case 'nativeRefunds': return s.nativeRefunds;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  };
}

test('example 10: the buyer is offered tryBuy and it is simulated from the buyer; a stranger is offered nothing and nothing is simulated', async () => {
  const receiver = addr(0xb2);
  const calls: { account: Address; to: Address; data: Hex }[] = [];
  const reader = receiverReader(state(), buyRequest());
  const asBuyer = await settleRequest({ reader, simulator: okSimulator(calls), receiver, commitment: C, caller: BUYER });
  assert.deepEqual(asBuyer.assessment.permitted, ['try-buy']);
  assert.equal(asBuyer.simulation?.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.account, BUYER);
  assert.equal(calls[0]?.to, receiver);
  assert.deepEqual(decodeFunctionData({ abi: moonaRHReceiverAbi, data: calls[0]!.data }), { functionName: 'tryBuy', args: [C] });
  const asStranger = await settleRequest({ reader, simulator: okSimulator(calls), receiver, commitment: C, caller: STRANGER });
  assert.equal(asStranger.chosen, null);
  assert.equal(asStranger.simulation, null);
  assert.equal(calls.length, 1, 'no simulation for a refused caller');
});

test('example 10: with the executor down past expiry, the buyer\'s next step is tryRefund, which pays refundTo', async () => {
  const receiver = addr(0xb2);
  const reader: ReceiverReader = { ...receiverReader(state(), buyRequest()), getBlock: async () => ({ timestamp: EXPIRY + 5n }) };
  const report = await settleRequest({ reader, simulator: okSimulator(), receiver, commitment: C, caller: STRANGER });
  assert.deepEqual(report.assessment.permitted, ['try-refund']);
  assert.equal(report.assessment.paidTo, BUYER);
  assert.equal(decodeFunctionData({ abi: moonaRHReceiverAbi, data: report.chosen!.data }).functionName, 'tryRefund');
});

test('example 10: an unknown commitment reads as unknown and builds nothing', async () => {
  const report = await settleRequest({ reader: receiverReader(state({ commitment: ZERO32, authenticated: false, creditedPrincipal: 0n }), null), simulator: okSimulator(), receiver: addr(0xb2), commitment: C, caller: BUYER });
  assert.equal(report.assessment.known, false);
  assert.equal(report.chosen, null);
});

async function sellFixture(over: { readonly graduated?: boolean; readonly nonceUsed?: boolean; readonly balance?: bigint } = {}) {
  const key = generatePrivateKey();
  const seller = privateKeyToAccount(key).address;
  const built = buildSellIntent({ ...V.input, seller });
  const signature = await signSellIntent(built.typedData, key);
  const curve = addr(0xc1);
  const reader: SellReader = {
    getChainId: async () => 4663,
    getBlock: async () => ({ timestamp: V.input.marketNow }),
    readContract: async ({ functionName }) => {
      switch (functionName) {
        case 'curve': return curve;
        case 'payoutChainId': return 8453n;
        case 'bridgeFloor': return V.input.bridgeFloor;
        case 'intentRouter': return ROUTER;
        case 'launchOf': return { exists: true, token: V.input.token };
        case 'graduated': return over.graduated ?? false;
        case 'sellIntentNonceUsed': return over.nonceUsed ?? false;
        case 'balanceOf': return over.balance ?? V.input.tokensIn;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  };
  return { seller, built, signature, reader, curve, intent: built.typedData.message };
}

test('example 11: a signature made now, an in-range fee and the bound executor give no violation and a simulated executeSell', async () => {
  const f = await sellFixture();
  const calls: { account: Address; to: Address; data: Hex }[] = [];
  const report = await checkExecuteSell({
    reader: f.reader, simulator: okSimulator(calls), factory: addr(0xfa), router: ROUTER, anchor: V.input.anchor, intent: f.intent, signature: f.signature,
    caller: V.input.executor, bridgeFee: 10_000_000_000n,
  });
  assert.deepEqual(report.violations, []);
  assert.equal(report.submitter, 'bound-executor');
  assert.equal(report.boundExecutor, V.input.executor);
  assert.equal(report.simulation?.ok, true);
  assert.equal(calls[0]?.account, V.input.executor);
  const decoded = decodeFunctionData({ abi: moonaIntentRouterAbi, data: calls[0]!.data });
  assert.equal(decoded.functionName, 'executeSell');
  assert.equal(decoded.args?.[2], f.curve);
  assert.equal(report.worstCaseDeliveredOnBase, V.input.minQuoteOutCurve - V.input.maxBridgeFee);
  assert.equal(decodeFunctionData({ abi: moonaTokenAbi, data: report.sellerCancellation.data }).functionName, 'invalidateSellIntentNonces');
});

test('example 11: the seller may self-submit the same signed intent', async () => {
  const f = await sellFixture();
  const report = await checkExecuteSell({
    reader: f.reader, simulator: okSimulator(), factory: addr(0xfa), router: ROUTER, anchor: V.input.anchor, intent: f.intent, signature: f.signature, caller: f.seller, bridgeFee: 0n,
  });
  assert.equal(report.submitter, 'seller');
  assert.deepEqual(report.violations, []);
});

test('example 11: a stranger, a signature over other terms, a used nonce and a lapsed deadline are each named and nothing is simulated', async () => {
  const f = await sellFixture();
  const calls: unknown[] = [];
  const args = { reader: f.reader, simulator: okSimulator(calls), factory: addr(0xfa), router: ROUTER, anchor: V.input.anchor, intent: f.intent, signature: f.signature, bridgeFee: 0n };

  const stranger = await checkExecuteSell({ ...args, caller: STRANGER });
  assert.deepEqual(stranger.violations.map((v) => v.error), ['WrongExecutor']);
  assert.equal(stranger.simulation, null);

  const tampered = await checkExecuteSell({ ...args, caller: V.input.executor, intent: { ...f.intent, tokensIn: f.intent.tokensIn + 1n } });
  assert.ok(tampered.violations.some((v) => v.error === 'BadSignature'), 'a changed term no longer recovers the seller');

  const garbage = await checkExecuteSell({ ...args, caller: V.input.executor, signature: `0x${'00'.repeat(65)}` });
  assert.ok(garbage.violations.some((v) => v.error === 'BadSignature'));

  const used = await sellFixture({ nonceUsed: true });
  const usedReport = await checkExecuteSell({ ...args, reader: used.reader, intent: used.intent, signature: used.signature, caller: used.seller });
  assert.ok(usedReport.violations.some((v) => v.error === 'IntentUsed'));

  const late: SellReader = { ...f.reader, getBlock: async () => ({ timestamp: V.input.deadline + 1n }) };
  const lateReport = await checkExecuteSell({ ...args, reader: late, caller: V.input.executor });
  assert.ok(lateReport.violations.some((v) => v.error === 'Expired'));
  assert.equal(calls.length, 0, 'nothing is simulated while a pre-custody check fails');
});

test('example 11: after graduation the pool floor binds, and the report shows it', async () => {
  const f = await sellFixture({ graduated: true });
  const report = await checkExecuteSell({
    reader: f.reader, simulator: okSimulator(), factory: addr(0xfa), router: ROUTER, anchor: V.input.anchor, intent: f.intent, signature: f.signature, caller: f.seller, bridgeFee: 0n,
  });
  assert.equal(report.graduated, true);
  assert.equal(report.bindingFloor, V.input.minQuoteOutPool);
});

function escrowReader(over: { balance: bigint; now: bigint; escrow?: Address }): EscrowReader {
  return {
    getBlock: async () => ({ timestamp: over.now }),
    readContract: async ({ functionName }) => {
      switch (functionName) {
        case 'refundEscrows': return over.escrow ?? addr(0xe5);
        case 'fillDeadline': return 1_000;
        case 'beneficiary': return BUYER;
        case 'asset': return addr(0xb4);
        case 'balanceOf': return over.balance;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  };
}

test('example 12: before the deadline release is refused without a call; after it, release and collect are both simulated', async () => {
  const early = await recoverOriginLeg({ reader: escrowReader({ balance: 9n, now: 1_000n }), simulator: okSimulator(), ingress: addr(0xa1), commitment: C, caller: STRANGER });
  assert.equal(early.assessment?.release.permitted, false);
  assert.equal(early.release?.simulation.ok, false);
  assert.equal(early.collectDeferredRefund?.simulation.ok, true);
  const calls: { to: Address; data: Hex }[] = [];
  const late = await recoverOriginLeg({ reader: escrowReader({ balance: 9n, now: 1_001n }), simulator: okSimulator(calls), ingress: addr(0xa1), commitment: C, caller: STRANGER });
  assert.deepEqual(late.assessment?.release, { permitted: true, movesValue: true, rule: 'release pays the escrow balance to the beneficiary' });
  assert.deepEqual(calls.map((c) => decodeFunctionData({ abi: moonaRefundEscrowAbi, data: c.data }).functionName).sort(), ['collectDeferredRefund', 'release']);
  assert.equal(late.beneficiary, BUYER);
});

test('example 12: a commitment the ingress never recorded has no escrow and nothing to recover', async () => {
  const report = await recoverOriginLeg({ reader: escrowReader({ balance: 0n, now: 5n, escrow: addr(0) }), simulator: okSimulator(), ingress: addr(0xa1), commitment: C, caller: STRANGER });
  assert.equal(report.escrow, null);
  assert.equal(report.release, null);
});

// ---- LayerZero packets ----

const INGRESS = XCHAIN_GOLDEN.create.ingress;
const RH_AUTH = addr(0xaa01);
const BASE_ENDPOINT = addr(0xe1);
const RH_ENDPOINT = addr(0xe2);
const goldenRequest = (): XRequest => XCHAIN_GOLDEN.create as unknown as XRequest;
const GUID = keccak256('0x6775');

function encodePacket(message: Hex, over: { receiver?: Address; sender?: Address; nonce?: bigint } = {}): Hex {
  return concat([
    '0x01', toHex(over.nonce ?? 7n, { size: 8 }), toHex(30_416, { size: 4 }), addressWord(over.sender ?? INGRESS), toHex(30_184, { size: 4 }),
    addressWord(over.receiver ?? RH_AUTH), GUID, message,
  ]);
}

function packetSentLog(endpoint: Address, packet: Hex) {
  return makeLog(endpointV2Abi as unknown as Abi, 'PacketSent', { encodedPayload: packet, options: '0x', sendLibrary: addr(0x51) }, { address: endpoint, blockNumber: 1n, logIndex: 0, transactionHash: `0x${'11'.repeat(32)}` });
}

test('the golden request used here has the protocol\'s commitment and a canonical AUTHORIZE message', () => {
  assert.equal(commitment(goldenRequest()), C);
});

test('authorizationPackets keeps only this commitment\'s AUTHORIZE packet from the endpoint, not a cancel or another endpoint\'s log', () => {
  const authorize = encodePacket(authMessage(goldenRequest(), AUTHORIZE));
  const cancel = encodePacket(authMessage(goldenRequest(), CANCEL));
  const logs = [packetSentLog(BASE_ENDPOINT, authorize), packetSentLog(BASE_ENDPOINT, cancel), packetSentLog(addr(0xdd), authorize)];
  const found = authorizationPackets(logs, BASE_ENDPOINT, C);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.guid, GUID);
  assert.equal(authorizationPackets(logs, BASE_ENDPOINT, XCHAIN_GOLDEN.buyHashes.commitment).length, 0);
});

test('the lzReceive call carries the packet\'s origin, the adapter as receiver, the guid and message, empty extra data and no value', () => {
  const packet = decodePacket(encodePacket(authMessage(goldenRequest(), AUTHORIZE)));
  const call = lzReceiveCall(RH_ENDPOINT, RH_AUTH, packet);
  const decoded = decodeFunctionData({ abi: endpointV2Abi, data: call.data });
  assert.equal(decoded.functionName, 'lzReceive');
  assert.deepEqual(decoded.args, [{ srcEid: 30_416, sender: addressWord(INGRESS), nonce: 7n }, RH_AUTH, GUID, packet.message, '0x']);
  assert.equal(call.to, RH_ENDPOINT);
  assert.equal(call.value, 0n);
  assert.equal(payloadHashOf(packet), keccak256(concat([GUID, packet.message])));
});

function redeliveryFixture(over: { endpointHash?: Hex; delivered?: boolean; authenticated?: boolean; now?: bigint; receiptPacket?: Hex }) {
  const message = authMessage(goldenRequest(), AUTHORIZE);
  const packet = over.receiptPacket ?? encodePacket(message);
  const hash = keccak256(concat([GUID, message]));
  const base: RedeliveryReader = {
    getBlock: async () => ({ timestamp: NOW }),
    getTransactionReceipt: async () => ({ logs: [packetSentLog(BASE_ENDPOINT, packet)] }),
    readContract: async ({ functionName }) => {
      if (functionName === 'endpoint') return BASE_ENDPOINT;
      throw new Error(`unexpected Base read ${functionName}`);
    },
  };
  const market: ReceiverReader = {
    getBlock: async () => ({ timestamp: over.now ?? NOW }),
    readContract: async ({ functionName, args }) => {
      switch (functionName) {
        case 'state': return { ...state({ authenticated: over.authenticated ?? false }), received: 0n, refunded: 0n, evidence: ZERO32, curve: addr(0), token: addr(0) };
        case 'request': return createRequest();
        case 'nativeRefunds': return 0n;
        case 'endpoint': return RH_ENDPOINT;
        case 'delivered': return over.delivered ?? false;
        case 'inboundPayloadHash': assert.equal(args?.[0], RH_AUTH); return over.endpointHash ?? hash;
        default: throw new Error(`unexpected Market read ${functionName}`);
      }
    },
  };
  return { base, market };
}

test('example 13: a verified, undelivered, unexpired authorization is simulated from the caller through the endpoint', async () => {
  const { base, market } = redeliveryFixture({});
  const calls: { account: Address; to: Address }[] = [];
  const report = await checkRedelivery({ base, market, simulator: okSimulator(calls), ingress: INGRESS, receiver: addr(0xb2), rhAuth: RH_AUTH, commitment: C, txHash: `0x${'11'.repeat(32)}`, caller: STRANGER });
  assert.equal(report.assessment?.state, 'verified-deliverable');
  assert.equal(report.simulation?.ok, true);
  assert.deepEqual(calls.map((c) => [c.account, c.to]), [[STRANGER, RH_ENDPOINT]]);
});

test('example 13: not verified, already delivered, expired and a foreign packet are reported and nothing is simulated', async () => {
  const run = async (over: Parameters<typeof redeliveryFixture>[0]) => {
    const calls: unknown[] = [];
    const { base, market } = redeliveryFixture(over);
    const report = await checkRedelivery({ base, market, simulator: okSimulator(calls), ingress: INGRESS, receiver: addr(0xb2), rhAuth: RH_AUTH, commitment: C, txHash: `0x${'11'.repeat(32)}`, caller: STRANGER });
    return { report, calls };
  };
  assert.equal((await run({ endpointHash: ZERO32 })).report.assessment?.state, 'not-verified-or-consumed');
  assert.equal((await run({ delivered: true })).report.assessment?.state, 'already-delivered');
  assert.equal((await run({ authenticated: true })).report.assessment?.state, 'already-delivered');
  assert.equal((await run({ now: EXPIRY + 1n })).report.assessment?.state, 'moot-expired');
  for (const over of [{ endpointHash: ZERO32 }, { delivered: true }, { now: EXPIRY + 1n }]) assert.equal((await run(over)).calls.length, 0);
  const foreign = await run({ receiptPacket: encodePacket(authMessage(goldenRequest(), AUTHORIZE), { sender: addr(0x01) }) });
  assert.equal(foreign.report.packet, null);
  const wrongReceiver = await run({ receiptPacket: encodePacket(authMessage(goldenRequest(), AUTHORIZE), { receiver: addr(0x02) }) });
  assert.equal(wrongReceiver.report.packet, null);
});

// ---------------------------------------------------------------------------------------------------------------------------
// Registry gate and selection.
// ---------------------------------------------------------------------------------------------------------------------------

test('while nothing is deployed the registry gate every execution example starts with stops with RegistryNotPopulatedError', () => {
  assert.throws(() => requireVersions(notDeployedRegistry(4663)), RegistryNotPopulatedError);
  assert.throws(() => requireIngress(notDeployedRegistry(8453)), RegistryNotPopulatedError);
});

test('a market version is the one named, else the single active one', () => {
  const v = (id: string, status: 'active' | 'closed') => ({ id, status }) as unknown as MoonaVersion;
  assert.equal(selectMarketVersion([v('a', 'closed'), v('b', 'active')], undefined).id, 'b');
  assert.throws(() => selectMarketVersion([v('a', 'active'), v('b', 'active')], undefined), /pass --version/);
  assert.equal(selectMarketVersion([v('a', 'active'), v('b', 'active')], 'a').id, 'a');
  assert.throws(() => selectMarketVersion([v('a', 'active')], 'zz'), /no version "zz"/);
});
