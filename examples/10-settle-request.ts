/**
 * Decide, for ONE caller, which of the receiver's actions is permitted for a Base-originated CREATE or BUY right now, build its
 * calldata and simulate it with `eth_call`. A single read-decide-simulate pass: no loop, no waiting, no store, and nothing is sent.
 *
 *   npm run example:settle -- --commitment 0x<64 hex> --caller 0x.. [--version <id>]
 *
 * The actions, all on `MoonaRHReceiver` on Robinhood Chain (see docs/11-independent-execution.md):
 *   tryCreate           anyone, once authorized and funded, before `expiry`
 *   tryBuy              the executor named in the commitment, or the buyer, once authorized and funded, before `expiry`
 *   tryRefund           anyone, from `expiry` (or after a cancel): pays WETH to the request's `refundTo`
 *   claimUnusedBudget   anyone: pays unused execution budget to `refundTo`
 * The caller pays Robinhood Chain gas for the transaction and is not reimbursed (the V1 execution reward is zero).
 *
 * Name the account that WOULD send in `--caller`: the same request is permitted for the buyer and refused for a stranger, which is the
 * point. The first permitted action is simulated; the others are listed. `eth_estimateGas` is reported when the call succeeds: it is
 * your node's estimate now, not a protocol figure.
 */
import { encodeFunctionData, type Address } from 'viem';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { assessReceiver, type ReceiverAction, type ReceiverAssessment, type ReceiverRequestView, type ReceiverStateView } from './_shared/execution-rules.ts';
import { requireBytes32, requireCaller, requireVersionField, selectMarketVersion, simulate, type SimulationClient, type SimulationResult } from './_shared/execution-io.ts';
import type { PreparedTx } from './_shared/ingress-cli.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireVersions } from './_shared/registry.ts';

const FUNCTION_OF: Record<ReceiverAction, 'tryCreate' | 'tryBuy' | 'tryRefund' | 'claimUnusedBudget'> = {
  'try-create': 'tryCreate', 'try-buy': 'tryBuy', 'try-refund': 'tryRefund', 'claim-unused-budget': 'claimUnusedBudget',
};

/** The reads a decision uses, as a client exposes them (a viem `PublicClient` fits it, cast once at the call site). */
export interface ReceiverReader {
  getBlock(args: { blockTag: 'latest' }): Promise<{ readonly timestamp: bigint }>;
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
}

export async function readReceiver(client: ReceiverReader, receiver: Address, commitment: `0x${string}`): Promise<{
  readonly now: bigint; readonly state: ReceiverStateView; readonly request: ReceiverRequestView | null;
}> {
  const read = (functionName: string, args: readonly unknown[]) => client.readContract({ address: receiver, abi: moonaRHReceiverAbi, functionName, args });
  const [block, rawState, rawRequest, nativeRefunds] = await Promise.all([
    client.getBlock({ blockTag: 'latest' }), read('state', [commitment]), read('request', [commitment]), read('nativeRefunds', [commitment]),
  ]);
  const s = rawState as { commitment: `0x${string}`; authenticated: boolean; terminal: number; creditedPrincipal: bigint; refundable: bigint; budget: bigint };
  const r = rawRequest as ReceiverRequestView;
  const known = !/^0x0{64}$/.test(s.commitment);
  return {
    now: block.timestamp,
    state: { commitment: s.commitment, authenticated: s.authenticated, terminal: Number(s.terminal), creditedPrincipal: s.creditedPrincipal, refundable: s.refundable, budget: s.budget, nativeRefunds: nativeRefunds as bigint },
    request: known ? { action: Number(r.action), creator: r.creator, executor: r.executor, refundTo: r.refundTo, principal: r.principal, executionReward: r.executionReward, expiry: BigInt(r.expiry) } : null,
  };
}

export function receiverCall(receiver: Address, action: ReceiverAction, commitment: `0x${string}`): PreparedTx {
  return {
    label: `MoonaRHReceiver.${FUNCTION_OF[action]}`, to: receiver, value: 0n,
    data: encodeFunctionData({ abi: moonaRHReceiverAbi, functionName: FUNCTION_OF[action], args: [commitment] }),
  };
}

export interface SettleReport {
  readonly assessment: ReceiverAssessment;
  readonly chosen: PreparedTx | null;
  readonly simulation: SimulationResult | null;
}

/** Decide, build the first permitted call, simulate it. */
export async function settleRequest(input: {
  readonly reader: ReceiverReader; readonly simulator: SimulationClient; readonly receiver: Address; readonly commitment: `0x${string}`; readonly caller: Address;
}): Promise<SettleReport> {
  const { now, state, request } = await readReceiver(input.reader, input.receiver, input.commitment);
  const assessment = assessReceiver(state, request, input.caller, now);
  const [first] = assessment.permitted;
  if (!first) return { assessment, chosen: null, simulation: null };
  const chosen = receiverCall(input.receiver, first, input.commitment);
  return { assessment, chosen, simulation: await simulate(input.simulator, input.caller, chosen) };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const market = loadRegistry(MARKET_CHAIN_ID);
  const version = selectMarketVersion(requireVersions(market), flags.get('version'));
  const receiver = requireVersionField(version, 'rhReceiver');
  const commitment = requireBytes32('commitment', flags.get('commitment'));
  const caller = requireCaller(flags.get('caller'));
  const client = createClient(market);
  await assertChain(client, market);
  const report = await settleRequest({ reader: client as unknown as ReceiverReader, simulator: client as unknown as SimulationClient, receiver, commitment, caller });
  console.log(json({
    commitment, caller, version: version.id, ...report,
    note: 'Nothing was sent. Send the call yourself from the caller account; it needs Robinhood Chain gas and earns no reward (V1 reward is zero). The decision mirrors the contract: the simulation is the check.',
  }));
}

runMain(import.meta.url, main);
