/**
 * Cross-chain tracking: decoding a Base request, folding the receiver's logs, and the status rule, on the request scenario the
 * core's own settlement tests use (principal 1,000 wei, Across deposit input 1,004; fixtures/core-test-data.ts).
 *
 * Structure labels, not core data: the commitment, every other address, block and log position, and the zero values of the
 * request fields that the scenario does not set.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, getAbiItem, getAddress, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { moonaRefundEscrowAbi } from '../abis/MoonaRefundEscrow.ts';
import { moonaAcrossV3AdapterAbi } from '../vendor/core/MoonaAcrossV3Adapter.ts';
import { decodeRequested, foldMarketLeg, reportRequest, sumRecovered } from '../examples/06-track-cross-chain.ts';
import { HARNESS_LAUNCH, SETTLEMENT_SCENARIO } from '../fixtures/core-test-data.ts';
import { makeLog, txHash } from './helpers.ts';

const { principal, fundingInput, dustFill } = SETTLEMENT_SCENARIO;
const commitment = `0x${'ab'.repeat(32)}` as Hex;
const zero = HARNESS_LAUNCH.zero;
const receiver = getAddress('0x00000000000000000000000000000000000000e1');
const escrow = getAddress('0x00000000000000000000000000000000000000e2');
const ingress = getAddress('0x00000000000000000000000000000000000000e3');
const buyer = getAddress('0x00000000000000000000000000000000000000b1');
const word = `0x${'00'.repeat(32)}` as Hex;

let counter = 0;
const meta = (address: typeof receiver, block = 10n) => ({ address, blockNumber: block, logIndex: (counter += 1), transactionHash: txHash(counter.toString(16).padStart(2, '0')) });
const rh = (eventName: string, args: Record<string, unknown>, block?: bigint) => makeLog(moonaRHReceiverAbi, eventName, { commitment, ...args }, meta(receiver, block));
const authenticated = (kind: number) => rh('Authenticated', { kind, evidence: word });
const funded = (received: bigint, credited: bigint, refundable: bigint) => rh('Funded', { received, principal: credited, refundable });
const outcome = (terminal: number, withMarket = true) => rh('Outcome', { terminal, curve: withMarket ? HARNESS_LAUNCH.curve : zero, token: withMarket ? HARNESS_LAUNCH.token : zero });
const refunded = (amount: bigint) => rh('Refunded', { beneficiary: buyer, amount });
const recovered = (amount: bigint) => makeLog(moonaRefundEscrowAbi, 'Recovered', { identity: commitment, beneficiary: buyer, amount }, meta(escrow));

const origin = { transactionHash: null, blockNumber: null, kind: 'buy' as const, creator: buyer, refundEscrow: escrow, principal, fundingInput, expiry: 0n, fillDeadline: 0n };
const status = (logs: ReturnType<typeof rh>[], recoveredAmounts: bigint[] = []) =>
  reportRequest(origin, foldMarketLeg(4663, logs), sumRecovered(8453, recoveredAmounts.map(recovered))).status;

test('requested only: nothing recorded yet', () => assert.equal(status([]), 'requested'));

test('funded and authenticated arrive in either order; ready is both; neither implies the other', () => {
  assert.equal(status([funded(principal, principal, 0n)]), 'funded');
  assert.equal(status([authenticated(1)]), 'authenticated');
  assert.equal(status([authenticated(1), funded(principal, principal, 0n)]), 'ready');
  assert.equal(status([funded(principal, principal, 0n), authenticated(1)]), 'ready');
});

test('a CANCEL packet emits Authenticated but authenticates nothing', () => assert.equal(status([authenticated(2)]), 'requested'));

test('an execution stands whatever else came back', () => {
  assert.equal(status([authenticated(1), funded(principal, principal, 0n), outcome(4)], [fundingInput]), 'executed');
  assert.equal(status([outcome(1)]), 'executed', 'a CREATE ending counts as executed too');
});

test('the origin leg owes the deposit input amount to the wei when the ticket never reached the market chain', () => {
  assert.equal(status([], [fundingInput - 1n]), 'requested', 'a sweep below the input amount repays nothing');
  assert.equal(status([], [fundingInput]), 'refunded', 'nothing reached the market chain, so the origin refund repays the request');
  assert.equal(status([outcome(3)], [fundingInput]), 'refunded');
});

test('a dust fill refunded on the market chain does not repay a ticket that never filled', () => {
  const dust = [funded(dustFill, 0n, dustFill), outcome(3), refunded(dustFill)];
  assert.equal(status(dust), 'expired');
  assert.equal(status(dust, [fundingInput]), 'refunded');
});

test('a confirmed cancel is cancelled until its refund is whole, then refunded', () => {
  const received = [authenticated(1), funded(principal, principal, 0n), outcome(2)];
  assert.equal(status([...received, refunded(principal / 2n)]), 'cancelled');
  assert.equal(status([...received, refunded(principal)]), 'refunded');
});

test('a refund after execution (clamp excess, returned duplicate) is not a settlement refund', () => {
  const leg = foldMarketLeg(4663, [funded(principal, principal, 0n), outcome(4), refunded(dustFill)]);
  assert.equal(leg.refundedAfterExecution, dustFill);
  assert.equal(leg.refundedBeforeExecution, 0n);
});

test('the ending never changes, and a late cancel cannot erase the market the request hit', () => {
  const leg = foldMarketLeg(4663, [outcome(4), outcome(2, false)]);
  assert.equal(leg.outcome, 'executed');
  assert.equal(leg.curve, getAddress(HARNESS_LAUNCH.curve));
  assert.equal(foldMarketLeg(4663, [outcome(2, false)]).curve, null, 'a zero address is "unknown", not a market');
});

test('logs delivered twice are counted once', () => {
  const fill = funded(principal, principal, 0n);
  const leg = foldMarketLeg(4663, [fill, fill, fill]);
  assert.equal(leg.received, principal);
  const sweep = recovered(fundingInput);
  assert.equal(sumRecovered(8453, [sweep, sweep]), fundingInput, 'the same sweep delivered twice is one sweep');
  assert.equal(sumRecovered(8453, [sweep, recovered(fundingInput)]), 2n * fundingInput, 'two distinct sweeps are two');
});

test('Requested decodes to the origin leg, and a payload that is not the canonical encoding is refused', () => {
  const requestType = [getAbiItem({ abi: moonaBaseIngressAbi, name: 'cancel' }).inputs[0]] as const;
  const ticketType = [getAbiItem({ abi: moonaAcrossV3AdapterAbi, name: 'deposit' }).outputs[0]] as const;
  const request = encodeAbiParameters(requestType, [{
    sourceChain: 8453n, ingress, destinationChain: 4663n, receiver, factory: zero, creator: buyer, nonce: 0n, principal, executionBudget: 0n, executionReward: 0n, expiry: 0n, executor: zero,
    launch: { name: '', symbol: '', metadataURI: '', metadataHash: word, creatorTaxBps: 0n, allocationBps: 0n, userSalt: word, anchorMetadata: false }, action: 2, refundTo: buyer,
    buy: { token: HARNESS_LAUNCH.token, minOut: 0n, recipient: buyer },
  }]);
  const ticket = encodeAbiParameters(ticketType, [{
    sourcePool: zero, destinationPool: zero, destinationChain: 4663n,
    relay: { depositor: word, recipient: word, exclusiveRelayer: word, inputToken: word, outputToken: word, inputAmount: fundingInput, outputAmount: principal, originChainId: 8453n, depositId: 0n, fillDeadline: 0, exclusivityDeadline: 0, message: '0x' },
  }]);
  const log = makeLog(moonaBaseIngressAbi, 'Requested', { commitment, creator: buyer, fundingTicket: word, request, ticket, refundEscrow: escrow }, meta(ingress, 5n));
  const decoded = decodeRequested(log);
  assert.equal(decoded.kind, 'buy');
  assert.equal(decoded.transactionHash, log.transactionHash);
  assert.equal(decoded.blockNumber, log.blockNumber);
  assert.equal(decoded.principal, principal);
  assert.equal(decoded.fundingInput, fundingInput);
  assert.equal(decoded.refundEscrow, escrow);
  const malformed = makeLog(moonaBaseIngressAbi, 'Requested', { commitment, creator: buyer, fundingTicket: word, request: `${request}00`, ticket, refundEscrow: escrow }, meta(ingress, 5n));
  assert.throws(() => decodeRequested(malformed), /canonical/);
});
