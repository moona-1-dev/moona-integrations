/** Paged eth_getLogs and the one identity every indexed log gets. */
import type { AbiEvent, Address, Hex, Log, PublicClient } from 'viem';

/** The identity of a log across chains: the transaction hash alone is not unique once two chains share a store. */
export function logKey(chainId: number, log: { transactionHash: Hex | null; logIndex: number | null }): string {
  if (log.transactionHash === null || log.logIndex === null) throw new Error('a pending log has no identity');
  return `${chainId}-${log.transactionHash}-${log.logIndex}`;
}

/** Keeps the first occurrence of each log key. Overlapping ranges, retries and reorg re-reads all deliver duplicates. */
export function dedupeLogs<T extends { transactionHash: Hex | null; logIndex: number | null }>(chainId: number, logs: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const log of logs) {
    const key = logKey(chainId, log);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(log);
  }
  return out;
}

/** Chain order: block, then position in the block. */
export function byChainOrder<T extends { blockNumber: bigint | null; logIndex: number | null }>(logs: readonly T[]): T[] {
  return [...logs].sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0));
}

export interface PagedQuery {
  readonly address: Address | readonly Address[];
  readonly event: AbiEvent;
  readonly args?: Record<string, unknown>;
  readonly fromBlock: bigint;
  readonly toBlock: bigint;
  /** The registry's `getLogsMaxRange`. */
  readonly maxRange: number;
}

/** eth_getLogs of one event over [fromBlock, toBlock] in windows of at most `maxRange` blocks. Raw logs, deduplicated, in chain order. */
export async function getLogsPaged(client: PublicClient, chainId: number, query: PagedQuery): Promise<Log[]> {
  const collected: Log[] = [];
  const span = BigInt(query.maxRange);
  for (let from = query.fromBlock; from <= query.toBlock; from += span) {
    const to = from + span - 1n < query.toBlock ? from + span - 1n : query.toBlock;
    // viem's getLogs overloads cannot express an `args` filter on a runtime-selected event; the call is the standard one.
    const params = { address: query.address, event: query.event, args: query.args, fromBlock: from, toBlock: to };
    const logs = await client.getLogs(params as unknown as Parameters<PublicClient['getLogs']>[0]);
    collected.push(...(logs as Log[]));
  }
  return byChainOrder(dedupeLogs(chainId, collected));
}

/**
 * The newest block an indexer should treat as settled: head minus the registry's reorg depth.
 * MOONA's reference indexer applies a shorter window than the registry declares (see docs/02-discovery.md).
 */
export function settledBlock(head: bigint, reorgDepthBlocks: number): bigint {
  const depth = BigInt(reorgDepthBlocks);
  return head > depth ? head - depth : 0n;
}
