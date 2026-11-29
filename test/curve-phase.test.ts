/**
 * Curve phase: seed state, the price fold, fee legs, dedup and attribution, against the core's curve-math test vectors
 * (vendor/core/curve-math.json, copied from the protocol's curve-math test vectors; provenance/manifest.json has the source path).
 *
 * What is NOT a core value: block numbers, log indexes and transaction hashes are sequencing labels, and the bytes32
 * commitment is a placeholder. The amounts are core vector rows; the token amount of the curve trades is computed with the
 * constant-product rule, which the first test proves reproduces every core `amountOut` vector.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { priceX18 } from '../vendor/core/price.ts';
import { normalizeTrades, seedReserves, type TradeInputs } from '../examples/04-index-trades.ts';
import { minimumOut } from '../examples/03-quote-and-build.ts';
import { HARNESS_LAUNCH } from '../fixtures/core-test-data.ts';
import { makeLog, txHash } from './helpers.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
interface Vectors {
  config: Record<string, string>;
  amountOut: { amountIn: string[]; reserveIn: string[]; reserveOut: string[]; expected: string[] };
  allocationCostByFee: { baseFeeBps: string[]; allocationBps: string[]; tokens: string[]; expected: string[] };
  splitFees: Record<'gross' | 'baseFeeBps' | 'creatorTaxBps' | 'windowTaxBps' | 'baseFee' | 'creatorTax' | 'windowTax' | 'net' | 'appliedWindowTaxBps', string[]>;
}
const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'core', 'curve-math.json'), 'utf8')) as Vectors;
const big = (value: string | undefined): bigint => BigInt(value ?? '0');
const config = (key: string) => big(vectors.config[key]);

/** Constant-product output, rounded down: the rule the core's amountOut vectors pin. */
const amountOut = (amountIn: bigint, reserveIn: bigint, reserveOut: bigint) => (amountIn * reserveOut) / (reserveIn + amountIn);

const curve = HARNESS_LAUNCH.curve;
const buyer = getAddress('0x00000000000000000000000000000000000000b1');
const receiver = getAddress('0x00000000000000000000000000000000000000e1');
const seed = seedReserves({ phantomQuote: config('phantomQuote'), totalSupplyAtLaunch: config('supply'), reservedTokens: config('reservedTokens'), creatorAllocationNetQuote: 0n, creatorAllocationTokens: 0n });

// The first split row with a window tax is the buy; its figures are the Bought event's fee legs.
const row = 0;
const split = {
  gross: big(vectors.splitFees.gross[row]), baseFee: big(vectors.splitFees.baseFee[row]), creatorTax: big(vectors.splitFees.creatorTax[row]),
  windowTax: big(vectors.splitFees.windowTax[row]), net: big(vectors.splitFees.net[row]),
};
const tokensOut = amountOut(split.net, seed.q, seed.t);
const afterBuy = { q: seed.q + split.net, t: seed.t - tokensOut };
const sellGross = amountOut(tokensOut, afterBuy.t, afterBuy.q);
const sellBaseFee = (sellGross * config('baseFeeBps')) / 10_000n;

const buyLog = (index: number, tx = txHash('a1')) => makeLog(moonaCurveAbi, 'Bought', { buyer, recipient: buyer, quoteIn: split.gross, tokensOut, baseFee: split.baseFee, creatorTax: split.creatorTax, windowTaxRemoved: split.windowTax, refund: 0n }, { address: curve, blockNumber: 100n, logIndex: index, transactionHash: tx });
const sellLog = (index: number, tx = txHash('a2')) => makeLog(moonaCurveAbi, 'Sold', { seller: buyer, recipient: buyer, tokensIn: tokensOut, quoteOut: sellGross - sellBaseFee, baseFee: sellBaseFee, creatorTax: 0n }, { address: curve, blockNumber: 101n, logIndex: index, transactionHash: tx });

const inputs = (over: Partial<TradeInputs>): TradeInputs => ({
  chainId: 4663, decimals: 18, seed, openingSqrtPriceX96: null, curveLogs: [], swapLogs: [], feeLogs: [], guardLogs: [], receiverLogs: [], routerLogs: [],
  timestamps: new Map([[100n, 1_000n], [101n, 1_001n]]), txFrom: new Map(), executors: new Set(), ...over,
});

test('the constant-product rule reproduces every core amountOut vector', () => {
  const v = vectors.amountOut;
  assert.ok(v.amountIn.length > 100);
  v.amountIn.forEach((amountIn, i) => assert.equal(amountOut(big(amountIn), big(v.reserveIn[i]), big(v.reserveOut[i])), big(v.expected[i]), `vector ${i}`));
});

test('the fee legs of every core splitFees vector add up: net = gross - base fee - creator tax - window tax', () => {
  const v = vectors.splitFees;
  v.gross.forEach((gross, i) => assert.equal(big(gross) - big(v.baseFee[i]) - big(v.creatorTax[i]) - big(v.windowTax[i]), big(v.net[i]), `vector ${i}`));
});

test('the seed state equals the core vector config: phantom quote and sellable tokens', () => {
  assert.deepEqual(seed, { q: config('phantomQuote'), t: config('sellableTokens') });
});

test('a Creator Buy moves the seed by its net quote and its tokens, and the cost matches the core allocation vectors', () => {
  const v = vectors.allocationCostByFee;
  const free = v.baseFeeBps.findIndex((bps) => bps === '0');
  assert.ok(free >= 0, 'the core vectors include a zero-fee allocation row, where cost is the net quote');
  const tokens = big(v.tokens[free]);
  const cost = big(v.expected[free]);
  // Constant product, rounded up in the curve's favour, against the untouched seed.
  assert.equal(cost, (seed.q * tokens + (seed.t - tokens) - 1n) / (seed.t - tokens));
  const moved = seedReserves({ phantomQuote: config('phantomQuote'), totalSupplyAtLaunch: config('supply'), reservedTokens: config('reservedTokens'), creatorAllocationNetQuote: cost, creatorAllocationTokens: tokens });
  assert.deepEqual(moved, { q: seed.q + cost, t: seed.t - tokens });
});

test('a buy and a sell fold the reserves: legs equal the core vector, prices are continuous, the curve keeps its rounding', () => {
  const rows = normalizeTrades(inputs({ curveLogs: [sellLog(2), buyLog(2)] })); // given out of order on purpose
  assert.equal(rows.length, 2);
  const [first, second] = rows;
  assert.ok(first && second);
  assert.equal(first.side, 'buy');
  assert.equal(first.reserveQuote, split.net, 'the reserve leg of a buy is the core vector net');
  assert.equal(first.quote, split.gross, 'the trade value of a buy is quoteIn, fees included');
  assert.equal(first.priceBeforeX18, priceX18(seed.q, seed.t, 18));
  assert.equal(first.priceAfterX18, priceX18(afterBuy.q, afterBuy.t, 18));
  assert.equal(second.side, 'sell');
  assert.equal(second.reserveQuote, sellGross, 'the reserve leg of a sell is the gross, before fees');
  assert.equal(second.quote, sellGross - sellBaseFee, 'the trade value of a sell is quoteOut, fees taken');
  assert.equal(second.priceBeforeX18, first.priceAfterX18, 'each fill opens where the last one closed');
  assert.ok(first.priceAfterX18 > first.priceBeforeX18, 'a buy raises the price');
  assert.ok(second.priceAfterX18 < second.priceBeforeX18, 'a sell lowers it');
  assert.ok(second.priceAfterX18 >= first.priceBeforeX18, 'a round trip leaves the curve no worse off: rounding stays with the reserve');
});

test('a log delivered twice is one trade', () => {
  const rows = normalizeTrades(inputs({ curveLogs: [buyLog(2), buyLog(2), buyLog(2)] }));
  assert.equal(rows.length, 1);
});

test('the same log index in two transactions is two trades: identity includes the transaction', () => {
  const rows = normalizeTrades(inputs({ curveLogs: [buyLog(2, txHash('a1')), buyLog(2, txHash('a3'))] }));
  assert.equal(rows.length, 2);
});

test('without a seed prices are 0n (unknown), never a guess', () => {
  const [only] = normalizeTrades(inputs({ seed: null, curveLogs: [buyLog(2)] }));
  assert.equal(only?.priceBeforeX18, 0n);
  assert.equal(only?.priceAfterX18, 0n);
});

test('a trade by a MOONA executor has no trader until the receiver names the person, and is tied to its request', () => {
  const commitment = `0x${'ab'.repeat(32)}` as const;
  const executorBuy = makeLog(moonaCurveAbi, 'Bought', { buyer: receiver, recipient: buyer, quoteIn: split.gross, tokensOut, baseFee: split.baseFee, creatorTax: split.creatorTax, windowTaxRemoved: split.windowTax, refund: 0n }, { address: curve, blockNumber: 100n, logIndex: 2, transactionHash: txHash('a1') });
  const named = makeLog(moonaRHReceiverAbi, 'Bought', { commitment, buyer, token: HARNESS_LAUNCH.token, spent: split.gross, tokensOut, refunded: 0n }, { address: receiver, blockNumber: 100n, logIndex: 5, transactionHash: txHash('a1') });
  const executors = new Set([receiver.toLowerCase()]);
  const [unnamed] = normalizeTrades(inputs({ curveLogs: [executorBuy], executors }));
  assert.equal(unnamed?.trader, null, 'the receiver is never the trader');
  assert.equal(unnamed?.executor, receiver);
  const [attributed] = normalizeTrades(inputs({ curveLogs: [executorBuy], receiverLogs: [named], executors }));
  assert.equal(attributed?.trader, buyer);
  assert.equal(attributed?.originRequestId, commitment);
  const [ordinary] = normalizeTrades(inputs({ curveLogs: [buyLog(2)], executors }));
  assert.equal(ordinary?.trader, buyer, 'an ordinary buy is its own buyer');
});

test('minimumOut: floor of quote x (10000 - slippage) / 10000, never above the quote, refuses a zero minimum', () => {
  for (const expected of vectors.amountOut.expected.slice(0, 50)) {
    const quoted = big(expected);
    if (quoted < 100n) continue;
    const minimum = minimumOut(quoted, 100);
    assert.ok(minimum < quoted && minimum >= (quoted * 99n) / 100n - 1n);
    assert.equal(minimumOut(quoted, 0), quoted);
  }
  assert.throws(() => minimumOut(0n, 100));
  assert.throws(() => minimumOut(1n, 100), /too small/);
  assert.throws(() => minimumOut(1_000n, 10_000));
  assert.throws(() => minimumOut(1_000n, -1));
});
