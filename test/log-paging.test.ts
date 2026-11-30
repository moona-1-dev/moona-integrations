/**
 * `getLogsPaged` (examples/_shared/logs.ts) against a fake endpoint that refuses any query matching more than LIMIT logs, the
 * way the official Robinhood Chain endpoint does: the refused window is split until every piece fits, and the result is every
 * log exactly once, in chain order. Errors that are not a result limit are thrown on the first call, never split.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpRequestError, InvalidInputRpcError, RpcRequestError, parseAbiItem, type Hex, type Log } from 'viem';
import { getLogsPaged, isLogLimitError, type LogsClient } from '../examples/_shared/logs.ts';

const LIMIT = 20;
const URL = 'https://rpc.invalid';
const event = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const address = '0x00000000000000000000000000000000000000f5' as const;

/** The endpoint's refusal as viem raises it: the JSON-RPC error inside an RpcRequestError inside InvalidInputRpcError. */
const limitError = () => new InvalidInputRpcError(new RpcRequestError({
  body: { method: 'eth_getLogs' }, error: { code: -32000, message: `logs matched by query exceeds limit of ${LIMIT}` }, url: URL,
}));

/** Deterministic chain: block b holds (b * 7) % 5 logs, so a 50-block window holds about 100. */
function logsAt(block: bigint): Log[] {
  const count = Number((block * 7n) % 5n);
  return Array.from({ length: count }, (_, logIndex) => ({
    address, blockHash: null, blockNumber: block, data: '0x', logIndex, removed: false, topics: [],
    transactionHash: `0x${block.toString(16).padStart(64, '0')}` as Hex, transactionIndex: 0,
  }) as unknown as Log);
}
function logsIn(from: bigint, to: bigint): Log[] {
  const out: Log[] = [];
  for (let b = from; b <= to; b += 1n) out.push(...logsAt(b));
  return out;
}

interface Call { from: bigint; to: bigint; ok: boolean }
function fakeEndpoint(behaviour: (from: bigint, to: bigint) => Log[]): { client: LogsClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    getLogs: async (params: { fromBlock: bigint; toBlock: bigint }) => {
      try {
        const logs = behaviour(params.fromBlock, params.toBlock);
        calls.push({ from: params.fromBlock, to: params.toBlock, ok: true });
        return logs;
      } catch (error) {
        calls.push({ from: params.fromBlock, to: params.toBlock, ok: false });
        throw error;
      }
    },
  } as unknown as LogsClient;
  return { client, calls };
}
const limited = (from: bigint, to: bigint) => {
  const logs = logsIn(from, to);
  if (logs.length > LIMIT) throw limitError();
  return logs;
};
const keys = (logs: readonly Log[]) => logs.map((l) => `${l.blockNumber}:${l.logIndex}`);

test('a window refused for its result size is split until each piece fits; every log comes back once, in chain order', async () => {
  const { client, calls } = fakeEndpoint(limited);
  const logs = await getLogsPaged(client, 4663, { address, event, fromBlock: 100n, toBlock: 199n, maxRange: 50 });
  assert.deepEqual(keys(logs), keys(logsIn(100n, 199n)));
  assert.ok(logs.length > 4 * LIMIT, 'the fixture must exceed the limit several times over');
  // The successful calls partition [100, 199]: no gap, no overlap, and none matched more than the limit.
  const served = calls.filter((c) => c.ok).sort((a, b) => Number(a.from - b.from));
  assert.equal(served[0]?.from, 100n);
  assert.equal(served.at(-1)?.to, 199n);
  for (let i = 1; i < served.length; i += 1) assert.equal(served[i]?.from, (served[i - 1]?.to ?? 0n) + 1n);
  for (const c of served) assert.ok(logsIn(c.from, c.to).length <= LIMIT);
  // Each window is first tried whole, at maxRange.
  assert.deepEqual(calls.filter((c) => !c.ok).slice(0, 1).map((c) => [c.from, c.to]), [[100n, 149n]]);
  assert.ok(calls.some((c) => c.from === 150n && c.to === 199n && !c.ok));
});

test('with no refusal the windows are exactly maxRange blocks, one call each (unchanged behaviour)', async () => {
  const { client, calls } = fakeEndpoint(logsIn);
  const logs = await getLogsPaged(client, 4663, { address, event, fromBlock: 100n, toBlock: 199n, maxRange: 50 });
  assert.deepEqual(calls.map((c) => [c.from, c.to]), [[100n, 149n], [150n, 199n]]);
  assert.equal(logs.length, logsIn(100n, 199n).length);
});

test('a single block that is still refused is thrown, after a bounded number of halvings', async () => {
  const { client, calls } = fakeEndpoint(() => { throw limitError(); });
  await assert.rejects(getLogsPaged(client, 4663, { address, event, fromBlock: 0n, toBlock: 1023n, maxRange: 1024 }), /exceeds limit/);
  assert.equal(calls.length, 11, 'one call per halving from 1,024 blocks down to 1 block');
  assert.deepEqual([calls.at(-1)?.from, calls.at(-1)?.to], [0n, 0n]);
});

test('a rate limit or any other error is thrown on the first call, never split', async () => {
  for (const error of [
    new HttpRequestError({ status: 429, url: URL, details: 'request limit reached' }),
    new Error('execution reverted'),
  ]) {
    const { client, calls } = fakeEndpoint(() => { throw error; });
    await assert.rejects(getLogsPaged(client, 8453, { address, event, fromBlock: 0n, toBlock: 999n, maxRange: 1000 }));
    assert.equal(calls.length, 1);
  }
});

test('isLogLimitError: the observed Robinhood Chain refusal through viem\'s cause chain, common provider wordings, and not rate limits', () => {
  assert.ok(isLogLimitError(limitError()));
  assert.ok(isLogLimitError(new Error('wrapped', { cause: { code: -32000, message: 'logs matched by query exceeds limit of 10000' } })));
  assert.ok(isLogLimitError(new Error('query returned more than 10000 results. Try with this block range [0x1, 0x2].')));
  assert.ok(isLogLimitError(new Error('exceed maximum block range: 50000')));
  assert.ok(isLogLimitError(new Error('Log response size exceeded.')));
  assert.equal(isLogLimitError(new HttpRequestError({ status: 429, url: URL, details: 'request limit reached' })), false);
  assert.equal(isLogLimitError(new Error('execution reverted')), false);
  assert.equal(isLogLimitError(undefined), false);
});
