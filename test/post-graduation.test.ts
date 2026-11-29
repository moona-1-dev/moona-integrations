/**
 * Pool phase and the stitch across graduation, against a graduation recorded from a fork trace
 * (vendor/core/real-graduation.ts) and the core's post-graduation test figures (fixtures/core-test-data.ts).
 *
 * Sequencing labels, not core data: block numbers other than 900, log indexes, transaction hashes, and the timestamp one
 * second after 1_700_009_000 used to place a trade in a second candle bucket.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress, zeroAddress } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaHookAbi } from '../abis/MoonaHook.ts';
import { buildSecondCandles, buildTransactionCandles, marketCapWei, publicVolumeWei } from '../examples/05-market-metrics.ts';
import { normalizeTrades, type TradeInputs } from '../examples/04-index-trades.ts';
import { GUARD_TRACE, HARNESS_LAUNCH, TRADE_FEE } from '../fixtures/core-test-data.ts';
import { lockedAmountsAt, lockedPosition, seedReconciles } from '../vendor/core/locked-liquidity.ts';
import { priceX18FromSqrtPriceX96 } from '../vendor/core/pool-price.ts';
import { priceX18 } from '../vendor/core/price.ts';
import { REAL } from '../vendor/core/real-graduation.ts';
import { hookChargesTradingFee, v4PoolFee, v4PoolId, v4PoolKey } from '../vendor/core/v4-pool.ts';
import { poolManagerSwapAbi } from '../vendor/core/v4-swap.ts';
import { makeLog, txHash } from './helpers.ts';

const trader = getAddress(TRADE_FEE.trader);
const router = getAddress('0x00000000000000000000000000000000000000f1');
const poolManager = getAddress('0x00000000000000000000000000000000000000f2');
const hook = getAddress(REAL.hook);

test('the recorded graduation: the pool key hashes to the recorded pool id, under the 0x38CC hook with a zero LP fee', () => {
  assert.equal(hookChargesTradingFee(REAL.hook), true, 'the hook address carries BEFORE_SWAP_RETURNS_DELTA: it charges the ETH fee');
  assert.equal(v4PoolFee({ hook: REAL.hook, baseFeeBps: 100, creatorTaxBps: 200 }), 0, 'the key fee is 0 whatever the launch rates are');
  const key = v4PoolKey({ token: REAL.token, hook: REAL.hook, fee: REAL.fee, tickSpacing: REAL.tickSpacing });
  assert.equal(key.currency0, zeroAddress);
  assert.equal(v4PoolId(key), REAL.poolId);
});

test('the locked position reconstructs from the pool key alone and reconciles with the recorded seed to within a unit', () => {
  const position = lockedPosition({ token: REAL.token, hook: REAL.hook, fee: REAL.fee, poolId: REAL.poolId, liquidity: REAL.liquidity });
  assert.ok(position);
  assert.equal(position.tickSpacing, REAL.tickSpacing, 'the spacing is recovered from the pool id');
  assert.equal(position.tickLower, REAL.tickLower);
  assert.equal(position.tickUpper, REAL.tickUpper);
  const atOpening = lockedAmountsAt(position, REAL.sqrtPriceX96);
  assert.ok(seedReconciles(atOpening, REAL), 'ETH and token amounts at the opening price equal the seed Graduated reported');
  const later = lockedAmountsAt(position, TRADE_FEE.sqrtPriceX96);
  assert.ok(later.quoteWei > atOpening.quoteWei, 'a lower sqrt price (token dearer) leaves more ETH in the position');
});

test('the pool price is the reciprocal orientation: ETH per token, not tokens per ETH', () => {
  const opening = priceX18FromSqrtPriceX96(REAL.sqrtPriceX96, 18);
  assert.equal(opening, ((1n << 192n) * 10n ** 18n) / (REAL.sqrtPriceX96 * REAL.sqrtPriceX96));
  assert.ok(priceX18FromSqrtPriceX96(TRADE_FEE.sqrtPriceX96, 18) > opening, 'a lower sqrt price is a dearer token');
});

const swap = (sender: `0x${string}`, side: 'buy' | 'sell', sqrt: bigint, index: number, tx: ReturnType<typeof txHash>, block: bigint = TRADE_FEE.blockNumber) => {
  const leg = TRADE_FEE[side];
  return makeLog(poolManagerSwapAbi, 'Swap', {
    id: TRADE_FEE.poolId, sender, amount0: side === 'buy' ? -leg.poolEth : leg.poolEth, amount1: side === 'buy' ? leg.tokens : -leg.tokens,
    sqrtPriceX96: sqrt, liquidity: TRADE_FEE.liquidity, tick: TRADE_FEE.tick, fee: 0,
  }, { address: poolManager, blockNumber: block, logIndex: index, transactionHash: tx });
};
const feeEvent = (side: 'buy' | 'sell', index: number, tx: ReturnType<typeof txHash>, block: bigint = TRADE_FEE.blockNumber) => {
  const leg = TRADE_FEE[side];
  return makeLog(moonaHookAbi, 'TradeFeeCharged', { poolId: TRADE_FEE.poolId, buy: side === 'buy', exactInput: true, poolEth: leg.poolEth, traderEth: leg.traderEth, baseFee: leg.baseFee, creatorTax: leg.creatorTax }, { address: hook, blockNumber: block, logIndex: index, transactionHash: tx });
};
const base = (over: Partial<TradeInputs>): TradeInputs => ({
  chainId: 4663, decimals: 18, seed: null, openingSqrtPriceX96: REAL.sqrtPriceX96, curveLogs: [], swapLogs: [], feeLogs: [], guardLogs: [], receiverLogs: [], routerLogs: [],
  timestamps: new Map([[TRADE_FEE.blockNumber, TRADE_FEE.timestamp], [TRADE_FEE.blockNumber + 1n, TRADE_FEE.timestamp + 1n]]), txFrom: new Map(), executors: new Set(), ...over,
});

test('a pool buy and sell are paired with their ETH fee: the trade value is what the trader paid or received', () => {
  const tx1 = txHash('c1');
  const tx2 = txHash('d2');
  const rows = normalizeTrades(base({
    swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx1), swap(router, 'sell', REAL.sqrtPriceX96, 4, tx2, TRADE_FEE.blockNumber + 1n)],
    feeLogs: [feeEvent('buy', 6, tx1), feeEvent('sell', 6, tx2, TRADE_FEE.blockNumber + 1n)],
    txFrom: new Map([[tx1, trader], [tx2, trader]]),
  }));
  assert.equal(rows.length, 2);
  const [buy, sell] = rows;
  assert.ok(buy && sell);
  assert.equal(buy.venue, 'v4');
  assert.equal(buy.quote, TRADE_FEE.buy.traderEth, 'the Swap shows the pool 0.97 ETH; the trader paid 1.00');
  assert.equal(buy.baseFee, TRADE_FEE.buy.baseFee);
  assert.equal(buy.creatorTax, TRADE_FEE.buy.creatorTax);
  assert.equal(buy.reserveQuote, TRADE_FEE.buy.poolEth, 'the price moved by the pool amount, not the trader amount');
  assert.equal(buy.trader, trader, 'a router is the executor; the transaction sender is the person');
  assert.equal(buy.executor, router);
  assert.equal(sell.quote, TRADE_FEE.sell.traderEth, 'the Swap shows the pool 0.5 ETH; the trader received 0.485');
  assert.equal(buy.priceBeforeX18, priceX18FromSqrtPriceX96(REAL.sqrtPriceX96, 18), 'the first swap opens at the graduation price');
  assert.equal(sell.priceBeforeX18, buy.priceAfterX18, 'each swap opens where the last one closed');
});

test('a swap with no matching fee event keeps the pool amounts and no fee legs, and a fee is never paired twice', () => {
  const tx = txHash('c1');
  const [unpaired] = normalizeTrades(base({ swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx)] }));
  assert.equal(unpaired?.quote, TRADE_FEE.buy.poolEth);
  assert.equal(unpaired?.baseFee, null);
  const twice = normalizeTrades(base({ swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx), swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 8, tx)], feeLogs: [feeEvent('buy', 6, tx)] }));
  assert.equal(twice[0]?.baseFee, TRADE_FEE.buy.baseFee);
  assert.equal(twice[1]?.baseFee, null, 'one fee event belongs to one swap');
});

test('the guard burn comes off the buyer: net tokens are the gross minus the burn, and the burn pairs by the gross output', () => {
  const tx = txHash('c1');
  // A guarded buy of the fork trace's size: the Swap reports the gross, the hook reports the burn.
  const gross = GUARD_TRACE.gross;
  const guardedSwap = makeLog(poolManagerSwapAbi, 'Swap', { id: TRADE_FEE.poolId, sender: trader, amount0: -TRADE_FEE.buy.poolEth, amount1: gross, sqrtPriceX96: TRADE_FEE.sqrtPriceX96, liquidity: TRADE_FEE.liquidity, tick: TRADE_FEE.tick, fee: 0 }, { address: poolManager, blockNumber: TRADE_FEE.blockNumber, logIndex: 4, transactionHash: tx });
  const burn = makeLog(moonaHookAbi, 'GuardShareBurned', { poolId: TRADE_FEE.poolId, rawOutput: gross, burned: GUARD_TRACE.burned, elapsed: 1n }, { address: hook, blockNumber: TRADE_FEE.blockNumber, logIndex: 8, transactionHash: tx });
  const [row] = normalizeTrades(base({ swapLogs: [guardedSwap], guardLogs: [burn] }));
  assert.equal(row?.tokens, GUARD_TRACE.net);
  assert.equal(row?.guardBurnedTokens, GUARD_TRACE.burned);
  assert.equal((row?.tokens ?? 0n) + (row?.guardBurnedTokens ?? 0n), gross);
  assert.equal(row?.reserveTokens, gross, 'the price moved by the gross amount');
});

test('a graduated market reads as one continuous history: curve trades, then pool trades, in chain order', () => {
  const tx = txHash('c1');
  const curveBuy = makeLog(moonaCurveAbi, 'Bought', { buyer: trader, recipient: trader, quoteIn: TRADE_FEE.buy.traderEth, tokensOut: TRADE_FEE.buy.tokens, baseFee: TRADE_FEE.buy.baseFee, creatorTax: TRADE_FEE.buy.creatorTax, windowTaxRemoved: 0n, refund: 0n }, { address: HARNESS_LAUNCH.curve, blockNumber: TRADE_FEE.blockNumber - 1n, logIndex: 3, transactionHash: txHash('b0') });
  const rows = normalizeTrades(base({
    curveLogs: [curveBuy], swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx)],
    timestamps: new Map([[TRADE_FEE.blockNumber - 1n, TRADE_FEE.timestamp - 5n], [TRADE_FEE.blockNumber, TRADE_FEE.timestamp]]),
  }));
  assert.deepEqual(rows.map((row) => row.venue), ['curve', 'v4']);
  assert.ok(rows[0] && rows[1] && rows[0].blockNumber < rows[1].blockNumber);
});

test('market cap is price x current supply: the reference price and the recorded supply give a whole-wei result', () => {
  const price = priceX18FromSqrtPriceX96(REAL.sqrtPriceX96, 18);
  const supply = 10n ** 27n;
  assert.equal(marketCapWei(price, supply, 18), (price * supply) / 10n ** 18n);
  assert.equal(marketCapWei(price, supply - GUARD_TRACE.burned, 18) < marketCapWei(price, supply, 18), true, 'burns lower the market cap through the supply');
});

test('volume sums trade values: buys at what was paid, sells at what was received', () => {
  const tx1 = txHash('c1');
  const tx2 = txHash('d2');
  const rows = normalizeTrades(base({
    swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx1), swap(router, 'sell', REAL.sqrtPriceX96, 4, tx2, TRADE_FEE.blockNumber + 1n)],
    feeLogs: [feeEvent('buy', 6, tx1), feeEvent('sell', 6, tx2, TRADE_FEE.blockNumber + 1n)],
  }));
  assert.equal(publicVolumeWei(rows), TRADE_FEE.buy.traderEth + TRADE_FEE.sell.traderEth);
});

test('second candles: one bucket per second that has a trade; price is the reserve movement per token on both sides', () => {
  const tx1 = txHash('c1');
  const tx2 = txHash('d2');
  const sameSecond = normalizeTrades(base({
    swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx1), swap(router, 'sell', REAL.sqrtPriceX96, 8, tx2)],
  }));
  const one = buildSecondCandles(sameSecond, 18);
  assert.equal(one.length, 1);
  const buyPrice = priceX18(TRADE_FEE.buy.poolEth, TRADE_FEE.buy.tokens, 18);
  const sellPrice = priceX18(TRADE_FEE.sell.poolEth, TRADE_FEE.sell.tokens, 18);
  assert.equal(one[0]?.openPriceX18, buyPrice);
  assert.equal(one[0]?.closePriceX18, sellPrice);
  assert.equal(one[0]?.highPriceX18, buyPrice > sellPrice ? buyPrice : sellPrice);
  assert.equal(one[0]?.lowPriceX18, buyPrice > sellPrice ? sellPrice : buyPrice);
  assert.equal(one[0]?.tradeCount, 2);
  assert.equal(one[0]?.volumeTokens, TRADE_FEE.buy.tokens + TRADE_FEE.sell.tokens);
  const apart = normalizeTrades(base({
    swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx1), swap(router, 'sell', REAL.sqrtPriceX96, 4, tx2, TRADE_FEE.blockNumber + 1n)],
  }));
  assert.deepEqual(buildSecondCandles(apart, 18).map((c) => c.bucketStart), [TRADE_FEE.timestamp, TRADE_FEE.timestamp + 1n]);
});

test('transaction candles: one bar per transaction; a buy then a sell in one transaction is one mixed bar with the first open and last close', () => {
  const tx = txHash('c1');
  const roundTrip = normalizeTrades(base({
    swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, tx), swap(router, 'sell', REAL.sqrtPriceX96, 8, tx)],
  }));
  const bars = buildTransactionCandles(roundTrip);
  assert.equal(bars.length, 1);
  const bar = bars[0];
  const opening = priceX18FromSqrtPriceX96(REAL.sqrtPriceX96, 18);
  const afterBuy = priceX18FromSqrtPriceX96(TRADE_FEE.sqrtPriceX96, 18);
  assert.equal(bar?.side, 'mixed');
  assert.equal(bar?.open, opening);
  assert.equal(bar?.close, opening, 'the sell returned the price to where it opened');
  assert.equal(bar?.high, afterBuy);
  assert.equal(bar?.low, opening);
  assert.equal(bar?.fills, 2);
  const separate = buildTransactionCandles(normalizeTrades(base({ swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, txHash('c1')), swap(router, 'sell', REAL.sqrtPriceX96, 8, txHash('d2'))] })));
  assert.equal(separate.length, 2);
  assert.equal(separate[0]?.side, 'buy');
  assert.equal(separate[1]?.side, 'sell');
});

test('a transaction with an unpriced fill is dropped whole, never drawn partial', () => {
  const rows = normalizeTrades(base({ openingSqrtPriceX96: null, swapLogs: [swap(router, 'buy', TRADE_FEE.sqrtPriceX96, 4, txHash('c1'))] }));
  assert.equal(rows[0]?.priceBeforeX18, 0n);
  assert.deepEqual(buildTransactionCandles(rows), []);
});
