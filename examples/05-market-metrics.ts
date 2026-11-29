/**
 * Price, market cap, liquidity, volume and candles, computed the way MOONA's reference indexer and app compute them.
 *
 *   npm run example:metrics -- snapshot <curve address>
 *   npm run example:metrics -- candles <trades.json>        (the output of 04-index-trades.ts)
 *
 * Definitions (docs/05-market-metrics.md has the sources):
 *   price       quote (ETH wei) per whole token, 1e18 fixed point. The stage picks the venue: the curve's marginal price
 *               `(phantomQuote + trackedQuote) / trackedTokens` before graduation, the pool's `sqrtPriceX96` after.
 *   market cap  price x current `totalSupply()` / 10^decimals, in ETH wei, in every phase. No circulating supply and no fully
 *               diluted value is computed. The figure falls at graduation with no trade (docs/05 explains why).
 *   liquidity   before graduation, the curve's real ETH reserve `trackedQuote` (the phantom quote is not liquidity). After
 *               graduation, the ETH and tokens MOONA's locked full-range position would pay at the pool price.
 *   volume      sum of public trades' `quote`: ETH paid on buys (fees included) plus ETH received on sells (fees taken).
 *               The Creator Buy is not a public trade and emits no `Bought`.
 *   candles     two forms, as in the reference implementation: one-second buckets, and one bar per transaction.
 */
import fs from 'node:fs';
import { decodeEventLog, getAbiItem, getAddress, type Address, type Hex } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaGraduatorAbi } from '../abis/MoonaGraduator.ts';
import { moonaLockerAbi } from '../abis/MoonaLocker.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { lockedAmountsAt, lockedPosition, seedReconciles } from '../vendor/core/locked-liquidity.ts';
import { marketPriceX18, priceX18FromSqrtPriceX96 } from '../vendor/core/pool-price.ts';
import { priceX18 } from '../vendor/core/price.ts';
import type { TradeRow } from './04-index-trades.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { getLogsPaged, settledBlock } from './_shared/logs.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireExternal, requireVersions, type MoonaVersion } from './_shared/registry.ts';
import { stateViewAbi } from './_shared/v4-external.ts';
import { v4PoolId } from '@moona/chain/v4-pool';

/** Market cap in ETH wei: `price x supply / 10^decimals`, truncating, as the reference indexer computes it. */
export function marketCapWei(priceX18Value: bigint, totalSupply: bigint, decimals: number): bigint {
  return (priceX18Value * totalSupply) / 10n ** BigInt(decimals);
}

/** Only public trades count towards volume. */
export function publicVolumeWei(trades: readonly Pick<TradeRow, 'quote'>[]): bigint {
  return trades.reduce((sum, trade) => sum + trade.quote, 0n);
}

export interface SecondCandle {
  /** UTC second; equals the block timestamp of the bucket's first trade. */
  readonly bucketStart: bigint;
  readonly openPriceX18: bigint;
  readonly highPriceX18: bigint;
  readonly lowPriceX18: bigint;
  readonly closePriceX18: bigint;
  readonly volumeTokens: bigint;
  readonly tradeCount: number;
}

const inChainOrder = <T extends { blockNumber: bigint; logIndex: number }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);

/**
 * One candle per second that holds a trade (seconds without a trade have no candle). Each fill's price is the quote that
 * moved the pool or reserve per token (`reserveQuote / reserveTokens`), on both sides, so a sell cannot print above a buy
 * by the fee. This is the reference indexer's candle table. Note that it prices a pool
 * swap on the pool's own Swap amounts, before the hook's ETH fee is added to the trade row.
 */
export function buildSecondCandles(trades: readonly TradeRow[], decimals: number): SecondCandle[] {
  const buckets = new Map<bigint, SecondCandle>();
  for (const trade of inChainOrder(trades)) {
    if (trade.reserveTokens <= 0n) continue;
    const price = priceX18(trade.reserveQuote, trade.reserveTokens, decimals);
    const existing = buckets.get(trade.timestamp);
    buckets.set(trade.timestamp, existing
      ? {
          ...existing,
          highPriceX18: existing.highPriceX18 > price ? existing.highPriceX18 : price,
          lowPriceX18: existing.lowPriceX18 < price ? existing.lowPriceX18 : price,
          closePriceX18: price,
          volumeTokens: existing.volumeTokens + trade.reserveTokens,
          tradeCount: existing.tradeCount + 1,
        }
      : { bucketStart: trade.timestamp, openPriceX18: price, highPriceX18: price, lowPriceX18: price, closePriceX18: price, volumeTokens: trade.reserveTokens, tradeCount: 1 });
  }
  return [...buckets.values()].sort((a, b) => Number(a.bucketStart - b.bucketStart));
}

export interface TransactionCandle {
  readonly transactionHash: Hex;
  readonly timestamp: bigint;
  readonly side: 'buy' | 'sell' | 'mixed';
  readonly open: bigint;
  readonly close: bigint;
  readonly high: bigint;
  readonly low: bigint;
  readonly volumeTokens: bigint;
  readonly quoteWei: bigint;
  readonly fills: number;
}

/**
 * One bar per transaction, the reference app's chart unit: open is the
 * marginal price before the transaction's first fill, close the price after its last, high and low the extremes of every
 * fill's endpoints (the constant-product price is monotone through a fill, so endpoints are the exact range). Colour is
 * close against open, never the side. A transaction with any unpriced fill (a 0n price) is dropped whole, never drawn partial.
 */
export function buildTransactionCandles(trades: readonly TradeRow[]): TransactionCandle[] {
  const groups = new Map<string, TradeRow[]>();
  for (const trade of inChainOrder(trades)) {
    const key = trade.transactionHash.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), trade]);
  }
  const bars: TransactionCandle[] = [];
  for (const fills of groups.values()) {
    const first = fills[0];
    const last = fills[fills.length - 1];
    if (!first || !last || fills.some((fill) => fill.priceBeforeX18 <= 0n || fill.priceAfterX18 <= 0n || fill.tokens <= 0n)) continue;
    const prices = fills.flatMap((fill) => [fill.priceBeforeX18, fill.priceAfterX18]);
    const sides = new Set(fills.map((fill) => fill.side));
    bars.push({
      transactionHash: first.transactionHash,
      timestamp: first.timestamp,
      side: sides.size === 1 ? first.side : 'mixed',
      open: first.priceBeforeX18,
      close: last.priceAfterX18,
      high: prices.reduce((a, b) => (a > b ? a : b)),
      low: prices.reduce((a, b) => (a < b ? a : b)),
      volumeTokens: fills.reduce((sum, fill) => sum + fill.tokens, 0n),
      quoteWei: fills.reduce((sum, fill) => sum + fill.quote, 0n),
      fills: fills.length,
    });
  }
  return bars;
}

async function snapshot(curve: Address): Promise<void> {
  const registry = loadRegistry(MARKET_CHAIN_ID);
  const versions = requireVersions(registry);
  const client = createClient(registry);
  await assertChain(client, registry);

  let version: MoonaVersion | undefined;
  let token: Address | undefined;
  for (const candidate of versions) {
    const launch = await client.readContract({ address: candidate.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] });
    if (launch.exists) {
      version = candidate;
      token = launch.token;
    }
  }
  if (!version || !token) throw new Error(`${curve} is not a launch of any registered factory version`);
  const block = await client.getBlockNumber();
  const at = { blockNumber: block };
  const c = <F extends 'graduated' | 'phantomQuote' | 'trackedQuote' | 'trackedTokens' | 'graduationThreshold'>(functionName: F) =>
    client.readContract({ address: curve, abi: moonaCurveAbi, functionName, ...at });
  const [graduated, phantomQuote, trackedQuote, trackedTokens, graduationThreshold, totalSupply, decimals] = await Promise.all([
    c('graduated'), c('phantomQuote'), c('trackedQuote'), c('trackedTokens'), c('graduationThreshold'),
    client.readContract({ address: token, abi: moonaTokenAbi, functionName: 'totalSupply', ...at }),
    client.readContract({ address: token, abi: moonaTokenAbi, functionName: 'decimals', ...at }),
  ]);

  let poolSqrtPriceX96: bigint | null = null;
  let liquidity: unknown = { phase: 'curve', realQuoteReserveWei: trackedQuote, graduationThresholdWei: graduationThreshold, progressBps: graduationThreshold > 0n ? (trackedQuote * 10_000n) / graduationThreshold : 0n };
  if (graduated) {
    const position = await client.readContract({ address: version.locker, abi: moonaLockerAbi, functionName: 'positionOf', args: [token], ...at });
    const key = position[0];
    const poolId = v4PoolId(key);
    poolSqrtPriceX96 = (await client.readContract({ address: requireExternal(registry, 'stateView'), abi: stateViewAbi, functionName: 'getSlot0', args: [poolId], ...at }))[0];
    const toBlock = settledBlock(block, registry.finality.reorgDepthBlocks);
    const [graduation] = await getLogsPaged(client, registry.chainId, {
      address: version.graduator, event: getAbiItem({ abi: moonaGraduatorAbi, name: 'Graduated' }), args: { curve }, fromBlock: BigInt(version.deploymentBlock), toBlock, maxRange: registry.getLogsMaxRange,
    });
    if (!graduation) throw new Error('graduated, but no Graduated log in the settled range; retry later');
    const g = decodeEventLog({ abi: moonaGraduatorAbi, eventName: 'Graduated', data: graduation.data, topics: graduation.topics }).args;
    const locked = lockedPosition({ token, hook: key.hooks, fee: key.fee, poolId, liquidity: g.liquidity });
    if (!locked) throw new Error('the locked position could not be reconstructed from the pool key');
    const atOpening = lockedAmountsAt(locked, g.sqrtPriceX96);
    // Self-check: at the opening price the position must equal the seed the graduator reported, to within one unit.
    if (!seedReconciles(atOpening, g)) throw new Error('locked position does not reconcile with the graduation seed; do not publish this figure');
    const now = lockedAmountsAt(locked, poolSqrtPriceX96);
    liquidity = { phase: 'pool', poolId, lockedQuoteWei: now.quoteWei, lockedTokenUnits: now.tokenUnits, note: 'MOONA locked full-range position only; the hook refuses every other liquidity add' };
  }
  const price = marketPriceX18({ graduated, poolSqrtPriceX96, phantomQuote, pricingQuote: trackedQuote, pricingTokens: trackedTokens, tokenDecimals: decimals });
  console.log(json({
    curve, token, block, stage: graduated ? 'graduated' : 'curve', priceX18: price, totalSupply,
    marketCapWei: price === null ? null : marketCapWei(price, totalSupply, decimals), liquidity,
    pricePoolOnlyX18: poolSqrtPriceX96 === null ? null : priceX18FromSqrtPriceX96(poolSqrtPriceX96, decimals),
  }));
}

function candles(file: string): void {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { trades: Record<string, unknown>[] };
  const big = (v: unknown) => BigInt(v as string);
  const trades = raw.trades.map((t): TradeRow => ({
    ...(t as unknown as TradeRow),
    quote: big(t.quote), tokens: big(t.tokens), blockNumber: big(t.blockNumber), timestamp: big(t.timestamp),
    priceBeforeX18: big(t.priceBeforeX18), priceAfterX18: big(t.priceAfterX18), reserveQuote: big(t.reserveQuote), reserveTokens: big(t.reserveTokens),
    baseFee: t.baseFee === null ? null : big(t.baseFee), creatorTax: t.creatorTax === null ? null : big(t.creatorTax),
    windowTaxRemoved: t.windowTaxRemoved === null ? null : big(t.windowTaxRemoved), guardBurnedTokens: t.guardBurnedTokens === null ? null : big(t.guardBurnedTokens),
  }));
  console.log(json({ volumeWei: publicVolumeWei(trades), secondCandles: buildSecondCandles(trades, 18), transactionCandles: buildTransactionCandles(trades) }));
}

async function main(): Promise<void> {
  const { positional } = parseArgs(process.argv.slice(2));
  const [command, arg] = positional;
  if (command === 'snapshot' && arg) return snapshot(getAddress(arg));
  if (command === 'candles' && arg) return candles(arg);
  throw new Error('usage: 05-market-metrics.ts snapshot <curve> | candles <trades.json>');
}

runMain(import.meta.url, main);
