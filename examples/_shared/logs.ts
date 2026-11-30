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

/** The one client method the pager uses; a viem `PublicClient` fits it. */
export type LogsClient = Pick<PublicClient, 'getLogs'>;

/**
 * How RPC endpoints word a refused `eth_getLogs` whose RESULT or RANGE is too large. Only the first is observed (the official
 * Robinhood Chain endpoint, 2026-11-27); the others are common provider wordings, not verified here. A limit worded
 * differently is not recognised: the call then fails with the endpoint's error, it never silently drops blocks. Rate limits
 * (HTTP 429, "request limit reached") are deliberately absent: a smaller range does not help them.
 */
const LOG_LIMIT_MESSAGES: readonly RegExp[] = [
  /logs matched by query exceeds limit/i,
  /query returned more than [\d,]+ results/i,
  /log response size exceeded/i,
  /exceeds? (the )?max(imum)? block range/i,
  /block range (is )?too (large|wide)/i,
  /block range limit exceeded/i,
  /limited to (a )?[\d,]+ (block )?range/i,
  /query exceeds max results/i,
];

/**
 * True when `error`, or anything in its `cause` chain, is an endpoint refusing a log query as too large. viem puts the
 * endpoint's own message in `details` and keeps the JSON-RPC error object (`{ code, message }`) as the innermost cause.
 */
export function isLogLimitError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; typeof current === 'object' && current !== null && depth < 10; depth += 1) {
    const { message, details, cause } = current as { message?: unknown; details?: unknown; cause?: unknown };
    const text = `${typeof message === 'string' ? message : ''} ${typeof details === 'string' ? details : ''}`;
    if (LOG_LIMIT_MESSAGES.some((pattern) => pattern.test(text))) return true;
    current = cause;
  }
  return typeof current === 'string' && LOG_LIMIT_MESSAGES.some((pattern) => pattern.test(current as string));
}

/**
 * eth_getLogs of one event over [fromBlock, toBlock] in windows of at most `maxRange` blocks. Raw logs, deduplicated, in chain
 * order. When the endpoint refuses a window as too large (`isLogLimitError`), that window is queried again as its two halves,
 * recursively, down to a single block; a single block that is still refused, and every other error, is thrown. The halves
 * cover the window exactly, with no gap and no overlap, so no block is skipped. Each window starts again at `maxRange`.
 */
export async function getLogsPaged(client: LogsClient, chainId: number, query: PagedQuery): Promise<Log[]> {
  const collected: Log[] = [];
  const span = BigInt(query.maxRange);
  for (let from = query.fromBlock; from <= query.toBlock; from += span) {
    const to = from + span - 1n < query.toBlock ? from + span - 1n : query.toBlock;
    collected.push(...(await getLogsWindow(client, query, from, to)));
  }
  return byChainOrder(dedupeLogs(chainId, collected));
}

async function getLogsWindow(client: LogsClient, query: PagedQuery, from: bigint, to: bigint): Promise<Log[]> {
  // viem's getLogs overloads cannot express an `args` filter on a runtime-selected event; the call is the standard one.
  const params = { address: query.address, event: query.event, args: query.args, fromBlock: from, toBlock: to };
  try {
    return (await client.getLogs(params as unknown as Parameters<PublicClient['getLogs']>[0])) as Log[];
  } catch (error) {
    if (from === to || !isLogLimitError(error)) throw error;
    const middle = from + (to - from) / 2n;
    const lower = await getLogsWindow(client, query, from, middle);
    return [...lower, ...(await getLogsWindow(client, query, middle + 1n, to))];
  }
}

/**
 * The newest block an indexer should treat as settled: head minus the registry's reorg depth.
 * MOONA's reference indexer applies a shorter window than the registry declares (see docs/02-discovery.md).
 */
export function settledBlock(head: bigint, reorgDepthBlocks: number): bigint {
  const depth = BigInt(reorgDepthBlocks);
  return head > depth ? head - depth : 0n;
}
