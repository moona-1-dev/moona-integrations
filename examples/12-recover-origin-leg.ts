/**
 * Recover the Base leg of a CREATE or BUY whose Across deposit was never filled: read the request's refund escrow, decide whether
 * `release()` and `collectDeferredRefund()` are permitted now, build both calls and simulate them with `eth_call`. One pass; nothing
 * is sent. Anyone may send either call; the escrow pays only its fixed beneficiary, the account that made the request.
 *
 *   npm run example:recover-origin -- --commitment 0x<64 hex> --caller 0x.. [--deployment <id>]
 *
 * What the contracts do (`MoonaRefundEscrow`):
 *   - `release()` pays the escrow's whole WETH balance to the beneficiary, and only strictly AFTER the request's `fillDeadline`: at
 *     the deadline itself an Across fill can still land. It is repeatable and a no-op while the balance is zero.
 *   - `collectDeferredRefund()` asks the Across pool to pay the escrow's deferred relayer refund INTO the escrow. It moves value in,
 *     never out, and reverts when Across owes the escrow nothing.
 * Across refunds an unfilled deposit to its depositor (the escrow) in a later bundle, hours after the deadline, so the sequence is:
 * wait for the deadline, `collectDeferredRefund()` when Across has credited the escrow, then `release()`.
 * Neither call involves MOONA's executor. The Robinhood Chain leg (a funded request that was authorized or not) is a separate
 * question: see `10-settle-request.ts` and `13-redeliver-authorization.ts`.
 */
import { encodeFunctionData, erc20Abi, isAddressEqual, zeroAddress, type Address } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { moonaRefundEscrowAbi } from '../abis/MoonaRefundEscrow.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { escrowActions, type EscrowAssessment } from './_shared/execution-rules.ts';
import { requireBytes32, requireCaller, simulate, type SimulationClient, type SimulationResult } from './_shared/execution-io.ts';
import { selectIngressDeployment, type PreparedTx } from './_shared/ingress-cli.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { INGRESS_CHAIN_ID, loadRegistry } from './_shared/registry.ts';

export interface EscrowReader {
  getBlock(args: { blockTag: 'latest' }): Promise<{ readonly timestamp: bigint }>;
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
}

export interface OriginRecoveryReport {
  readonly escrow: Address | null;
  readonly beneficiary: Address | null;
  readonly fillDeadline: bigint | null;
  readonly balance: bigint | null;
  readonly assessment: EscrowAssessment | null;
  readonly release: { readonly tx: PreparedTx; readonly simulation: SimulationResult } | null;
  readonly collectDeferredRefund: { readonly tx: PreparedTx; readonly simulation: SimulationResult } | null;
  readonly note: string;
}

export const escrowCall = (escrow: Address, functionName: 'release' | 'collectDeferredRefund'): PreparedTx => ({
  label: `MoonaRefundEscrow.${functionName}`, to: escrow, value: 0n, data: encodeFunctionData({ abi: moonaRefundEscrowAbi, functionName }),
});

/** Read the escrow of a commitment, decide, simulate. The escrow address is the ingress's own record (`refundEscrows`). */
export async function recoverOriginLeg(input: {
  readonly reader: EscrowReader; readonly simulator: SimulationClient; readonly ingress: Address; readonly commitment: `0x${string}`; readonly caller: Address;
}): Promise<OriginRecoveryReport> {
  const { reader } = input;
  const escrow = (await reader.readContract({ address: input.ingress, abi: moonaBaseIngressAbi, functionName: 'refundEscrows', args: [input.commitment] })) as Address;
  if (isAddressEqual(escrow, zeroAddress)) {
    return { escrow: null, beneficiary: null, fillDeadline: null, balance: null, assessment: null, release: null, collectDeferredRefund: null, note: 'The ingress has no request under this commitment: nothing to recover on Base.' };
  }
  const read = (address: Address, abi: readonly unknown[], functionName: string, args?: readonly unknown[]) =>
    reader.readContract({ address, abi, functionName, ...(args ? { args } : {}) });
  const [block, fillDeadline, beneficiary, asset] = await Promise.all([
    reader.getBlock({ blockTag: 'latest' }), read(escrow, moonaRefundEscrowAbi, 'fillDeadline'), read(escrow, moonaRefundEscrowAbi, 'beneficiary'), read(escrow, moonaRefundEscrowAbi, 'asset'),
  ]);
  const balance = (await read(asset as Address, erc20Abi, 'balanceOf', [escrow])) as bigint;
  const assessment = escrowActions({ now: block.timestamp, fillDeadline: BigInt(fillDeadline as number), balance });
  const collectTx = escrowCall(escrow, 'collectDeferredRefund');
  const releaseTx = escrowCall(escrow, 'release');
  return {
    escrow, beneficiary: beneficiary as Address, fillDeadline: BigInt(fillDeadline as number), balance, assessment,
    release: { tx: releaseTx, simulation: assessment.release.permitted ? await simulate(input.simulator, input.caller, releaseTx) : { ok: false, revert: 'NotExpired' } },
    collectDeferredRefund: { tx: collectTx, simulation: await simulate(input.simulator, input.caller, collectTx) },
    note: 'Nothing was sent. Either call may be sent by any account and pays Base gas; only the beneficiary is ever paid. A simulation that reverts NoRelayerRefundToClaim means Across has not credited the escrow yet (a later bundle).',
  };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const base = loadRegistry(INGRESS_CHAIN_ID);
  const deployment = selectIngressDeployment(base, flags.get('deployment'));
  const commitment = requireBytes32('commitment', flags.get('commitment'));
  const caller = requireCaller(flags.get('caller'));
  const client = createClient(base);
  await assertChain(client, base);
  console.log(json(await recoverOriginLeg({ reader: client as unknown as EscrowReader, simulator: client as unknown as SimulationClient, ingress: deployment.ingress, commitment, caller })));
}

runMain(import.meta.url, main);
