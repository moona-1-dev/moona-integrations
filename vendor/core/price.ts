/**
 * Candle price basis for MoonaCurve fills.
 *
 * THE ONE RULE. A candle's price must be the quote that moved through the CURVE RESERVE per token, on
 * both sides. It is not the amount the trader paid, and it is not the amount the trader received: those
 * two differ from the reserve movement by the fee legs, and in opposite directions.
 *
 * WHY. Pricing a buy on `quoteIn` (fees INCLUDED) and a sell on `quoteOut` (fees EXCLUDED) puts the sides on opposite
 * sides of the fee and manufactures a spread of `baseFee + creatorTax + windowTax` in each direction with no trade behind
 * it. At a 1% base fee plus 1.5% creator tax that is roughly 5.2% round trip, enough to invert a candle's colour.
 * Buy/sell side must never decide a candle's colour.
 *
 * WHY THESE TWO EXPRESSIONS. Read off `MoonaCurve.sol`, which prices both directions from the reserve:
 *
 *   buy   `tokensOut = CurveMath.amountOut(f.net, q, t)` where
 *         `f = CurveMath.splitFees(quoteIn, baseFeeBps, creatorTaxBps, currentWindowTaxBps())`
 *         and `splitFees` sets `s.net = grossQuote - (baseFee + creatorTax + windowTax)`.
 *         `Bought` carries quoteIn, tokensOut, baseFee, creatorTax, windowTaxRemoved (= f.windowTax),
 *         and its `quoteIn` is already the post-clamp value that was split, so
 *         `f.net = quoteIn - baseFee - creatorTax - windowTaxRemoved`.
 *
 *   sell  `gross = CurveMath.amountOut(tokensIn, t, q)`, `f = splitFees(gross, base, creator, 0)`,
 *         `quoteOut = f.net`. No window tax applies to a sell, so
 *         `gross = quoteOut + baseFee + creatorTax`.
 *
 * Both reduce to "quote that entered or left the price reserve, per token" — a single economic basis.
 *
 * NOT THE v4 PATH. Post-graduation swaps are priced from the pool's own settled `amount0`/`amount1`
 * (see `normalizeV4Swap`), which already puts both directions on the pool's execution basis.
 */

/** Fee legs carried by both curve trade events. Window tax exists on buys only. */
export interface FeeLegs {
  readonly baseFee: bigint;
  readonly creatorTax: bigint;
  readonly windowTaxRemoved?: bigint;
}

/**
 * The quote a BUY actually delivered to the reserve: `f.net`.
 *
 * `quoteIn` is what the buyer sent (post-clamp, matching the event), so the three fee legs come off.
 */
export function buyReserveQuote(quoteIn: bigint, fees: FeeLegs): bigint {
  return quoteIn - fees.baseFee - fees.creatorTax - (fees.windowTaxRemoved ?? 0n);
}

/**
 * The quote a SELL actually drew from the reserve: `gross`.
 *
 * `quoteOut` is the seller's net proceeds, so the fee legs go back on.
 */
export function sellReserveQuote(quoteOut: bigint, fees: FeeLegs): bigint {
  return quoteOut + fees.baseFee + fees.creatorTax;
}

/**
 * Quote-asset-per-token at 1e18, the canonical candle price.
 *
 * A non-positive token amount or an implausible decimals value
 * yields 0 rather than a divide-by-zero or a nonsense price.
 */
export function priceX18(quote: bigint, tokens: bigint, tokenDecimals: number): bigint {
  if (quote < 0n || tokens <= 0n || !Number.isSafeInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 36) return 0n;
  return (quote * 10n ** BigInt(tokenDecimals)) / tokens;
}

/**
 * The v4 marginal price, re-exported from `pool-price.ts` so that price arithmetic has a single door: two copies of a
 * reciprocal conversion are the worst kind of duplicate, since inverting it produces no error, only a price that is upside
 * down.
 */
export { priceX18FromSqrtPriceX96 } from '@moona/chain/pool-price';
