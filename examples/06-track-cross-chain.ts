/**
 * Track one Base-originated CREATE or BUY end to end, by its commitment, and say where it stands.
 *
 *   npm run example:xchain -- <commitment bytes32>
 *
 * A Base request touches two chains. The commitment (a hash of the request, not including any chain id) is the one id both
 * chains share:
 *   Base 4663-bound request:  MoonaBaseIngress.Requested(commitment, creator, ...)      opens it; names the person
 *   Base escrow:              MoonaRefundEscrow.Recovered(identity = commitment, ...)    the origin leg's refund
 *   Robinhood Chain:          MoonaRHReceiver.Authenticated / Funded / Outcome / Bought / Refunded / BudgetFunded
 * The two receiver legs (`Authenticated`, `Funded`) arrive in either order. The status is a function of everything recorded,
 * never of the last event: the protocol's own rule, vendored in vendor/core/settlement.ts, is applied unchanged.
 *
 * What this cannot see (the protocol says so too): `claimUnusedBudget`, `claimExecutionCredit` and the escrow's
 * `collectDeferredRefund` move value and emit nothing; a Base SELL leaves no Base transaction at all (it starts as a
 * signature and first appears as `MoonaToken.SellIntentConsumed` / `MoonaIntentRouter.SellExecuted`, keyed by an intent
 * digest, not a commitment).
 *
 * Needs populated registry/4663.json and registry/8453.json.
 */
import { decodeAbiParameters, decodeEventLog, encodeAbiParameters, getAbiItem, type Abi, type Address, type Hex, type Log } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { moonaRefundEscrowAbi } from '../abis/MoonaRefundEscrow.ts';
import { moonaAcrossV3AdapterAbi } from '../vendor/core/MoonaAcrossV3Adapter.ts';
import { MARKET_OUTCOME, requestStatus, type MarketOutcome, type RequestStatus, type SettlementFacts } from '../vendor/core/settlement.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { byChainOrder, dedupeLogs, getLogsPaged, settledBlock } from './_shared/logs.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, requireIngress, requireVersions } from './_shared/registry.ts';

/** `Requested.request` is an `abi.encode(X.Request)`; the tuple is read from the compiled `cancel` ABI, not retyped. */
const requestType = [getAbiItem({ abi: moonaBaseIngressAbi, name: 'cancel' }).inputs[0]] as const;
/** `Requested.ticket` is an `abi.encode(X.Ticket)`; its tuple is the output of the funding adapter's `deposit`. */
const ticketType = [getAbiItem({ abi: moonaAcrossV3AdapterAbi, name: 'deposit' }).outputs[0]] as const;
const ACTIONS: Record<number, 'create' | 'buy' | undefined> = { 1: 'create', 2: 'buy' };

export interface OriginLeg {
  /** The Base transaction that made the request, and its block. */
  readonly transactionHash: Hex | null;
  readonly blockNumber: bigint | null;
  readonly kind: 'create' | 'buy';
  readonly creator: Address;
  readonly refundEscrow: Address;
  readonly principal: bigint;
  /** What Across refunds to the escrow if the deposit is never filled. */
  readonly fundingInput: bigint;
  readonly expiry: bigint;
  readonly fillDeadline: bigint;
}

/**
 * Reads a `Requested` log. The request must be the exact canonical encoding of the current request version: an older or
 * malformed payload would decode with shifted fields into plausible numbers, so it is refused instead.
 */
export function decodeRequested(log: Log): OriginLeg {
  const { args } = decodeEventLog({ abi: moonaBaseIngressAbi, eventName: 'Requested', data: log.data, topics: log.topics });
  const [request] = decodeAbiParameters(requestType, args.request);
  if (encodeAbiParameters(requestType, [request]).toLowerCase() !== args.request.toLowerCase()) throw new Error('Requested.request is not the canonical encoding of a current request; refusing to read it');
  const kind = ACTIONS[Number(request.action)];
  if (!kind) throw new Error(`Requested.request declares action ${request.action}, which is neither CREATE nor BUY`);
  const [ticket] = decodeAbiParameters(ticketType, args.ticket);
  return {
    transactionHash: log.transactionHash, blockNumber: log.blockNumber,
    kind, creator: args.creator, refundEscrow: args.refundEscrow, principal: request.principal,
    fundingInput: ticket.relay.inputAmount, expiry: BigInt(request.expiry), fillDeadline: BigInt(ticket.relay.fillDeadline),
  };
}

export interface MarketLeg {
  readonly authenticated: boolean;
  readonly funded: boolean;
  readonly outcome: MarketOutcome | null;
  readonly received: bigint;
  readonly largestFill: bigint;
  readonly refundedBeforeExecution: bigint;
  readonly refundedAfterExecution: bigint;
  readonly budgetFunded: bigint;
  readonly curve: Address | null;
  readonly token: Address | null;
  readonly buyer: Address | null;
}

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * Folds the receiver's logs for one commitment, in chain order, each log counted once.
 *
 *  - `Authenticated` only authenticates when `kind` is 1 (AUTHORIZE); a CANCEL packet (2) emits it too.
 *  - `Funded.principal` is what was credited; a late or duplicate fill credits 0 but still arrives (`received`).
 *  - The first non-OPEN `Outcome` is the ending and never changes; a later `Outcome` is a re-emission, and a cancel after
 *    completion re-emits it with `curve` and `token` zeroed, so the addresses are never overwritten from it.
 *  - `Refunded` repays the request only while it has not executed; after execution it is a clamp refund or a returned
 *    duplicate fill.
 */
export function foldMarketLeg(chainId: number, logs: readonly Log[]): MarketLeg {
  let leg: MarketLeg = { authenticated: false, funded: false, outcome: null, received: 0n, largestFill: 0n, refundedBeforeExecution: 0n, refundedAfterExecution: 0n, budgetFunded: 0n, curve: null, token: null, buyer: null };
  for (const log of byChainOrder(dedupeLogs(chainId, logs))) {
    const event = decodeEventLog({ abi: moonaRHReceiverAbi, data: log.data, topics: log.topics });
    switch (event.eventName) {
      case 'Authenticated':
        if (Number(event.args.kind) === 1) leg = { ...leg, authenticated: true };
        break;
      case 'Funded':
        leg = { ...leg, funded: leg.funded || event.args.principal > 0n, received: leg.received + event.args.received, largestFill: event.args.received > leg.largestFill ? event.args.received : leg.largestFill };
        break;
      case 'Outcome': {
        const outcome = MARKET_OUTCOME[Number(event.args.terminal)];
        if (!outcome || leg.outcome !== null) break;
        const known = (address: Address) => (address === ZERO ? null : address);
        leg = { ...leg, outcome, curve: known(event.args.curve), token: known(event.args.token) };
        break;
      }
      case 'Bought':
        leg = { ...leg, outcome: leg.outcome ?? 'executed', token: event.args.token, buyer: event.args.buyer };
        break;
      case 'Refunded':
        leg = leg.outcome === 'executed' ? { ...leg, refundedAfterExecution: leg.refundedAfterExecution + event.args.amount } : { ...leg, refundedBeforeExecution: leg.refundedBeforeExecution + event.args.amount };
        break;
      case 'BudgetFunded':
        leg = { ...leg, budgetFunded: leg.budgetFunded + event.args.amount };
        break;
      default:
        break;
    }
  }
  return leg;
}

/** Sum of `Recovered` amounts of the request's escrow, each log once. */
export function sumRecovered(chainId: number, logs: readonly Log[]): bigint {
  return dedupeLogs(chainId, logs).reduce((sum, log) => sum + decodeEventLog({ abi: moonaRefundEscrowAbi, eventName: 'Recovered', data: log.data, topics: log.topics }).args.amount, 0n);
}

export interface RequestReport {
  readonly status: RequestStatus;
  readonly facts: SettlementFacts;
  readonly origin: OriginLeg | null;
  readonly market: MarketLeg;
}

/** Combines both legs into the protocol's settlement facts and status. A missing origin leg (not yet indexed) is not an error. */
export function reportRequest(origin: OriginLeg | null, market: MarketLeg, originRecovered: bigint): RequestReport {
  const facts: SettlementFacts = {
    funded: market.funded, authenticated: market.authenticated, outcome: market.outcome,
    principal: origin?.principal ?? null, fundingInput: origin?.fundingInput ?? null, originRecovered,
    marketReceived: market.received, largestFill: market.largestFill, marketRefunded: market.refundedBeforeExecution,
  };
  return { status: requestStatus(facts), facts, origin, market };
}

async function main(): Promise<void> {
  const { positional } = parseArgs(process.argv.slice(2));
  const commitment = positional[0] as Hex | undefined;
  if (!commitment || !/^0x[0-9a-fA-F]{64}$/.test(commitment)) throw new Error('usage: 06-track-cross-chain.ts <commitment bytes32>');

  const base = loadRegistry(INGRESS_CHAIN_ID);
  const market = loadRegistry(MARKET_CHAIN_ID);
  const ingress = requireIngress(base);
  const versions = requireVersions(market);
  const baseClient = createClient(base);
  const marketClient = createClient(market);
  await assertChain(baseClient, base);
  await assertChain(marketClient, market);
  const baseTo = settledBlock(await baseClient.getBlockNumber(), base.finality.reorgDepthBlocks);
  const marketTo = settledBlock(await marketClient.getBlockNumber(), market.finality.reorgDepthBlocks);

  let origin: OriginLeg | null = null;
  let recovered = 0n;
  for (const deployment of ingress) {
    const [requested] = await getLogsPaged(baseClient, base.chainId, { address: deployment.ingress, event: getAbiItem({ abi: moonaBaseIngressAbi, name: 'Requested' }), args: { commitment }, fromBlock: BigInt(deployment.deploymentBlock), toBlock: baseTo, maxRange: base.getLogsMaxRange });
    if (!requested) continue;
    origin = decodeRequested(requested);
    const escrowLogs = await getLogsPaged(baseClient, base.chainId, { address: origin.refundEscrow, event: getAbiItem({ abi: moonaRefundEscrowAbi, name: 'Recovered' }), args: { identity: commitment }, fromBlock: requested.blockNumber ?? BigInt(deployment.deploymentBlock), toBlock: baseTo, maxRange: base.getLogsMaxRange });
    recovered = sumRecovered(base.chainId, escrowLogs);
  }

  const receiverLogs: Log[] = [];
  for (const version of versions) {
    if (!version.rhReceiver) continue;
    for (const name of ['Authenticated', 'Funded', 'Outcome', 'Bought', 'Refunded', 'BudgetFunded'] as const) {
      receiverLogs.push(...(await getLogsPaged(marketClient, market.chainId, { address: version.rhReceiver, event: getAbiItem({ abi: moonaRHReceiverAbi as Abi, name }) as never, args: { commitment }, fromBlock: BigInt(version.deploymentBlock), toBlock: marketTo, maxRange: market.getLogsMaxRange })));
    }
  }
  console.log(json({ commitment, ...reportRequest(origin, foldMarketLeg(market.chainId, receiverLogs), recovered) }));
}

runMain(import.meta.url, main);
