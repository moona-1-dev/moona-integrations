/**
 * The Uniswap v4 pool price, in MOONA's orientation.
 *
 * ── ONE CONVERSION ──
 *
 * Everything that shows, folds or compares a pool price must use the same number. A second copy of this conversion would
 * be the worst kind of duplicate — inverting it produces no error, just a price that is the reciprocal of the truth. So it
 * is defined once, here.
 *
 * ── THE ORIENTATION, WHICH IS THE WHOLE DIFFICULTY ──
 *
 * v4 prices currency1 in terms of currency0. MOONA's quote asset is native ETH, `address(0)`, which sorts
 * below every token address, so the quote is ALWAYS currency0 and the launch token is always currency1.
 * The pool therefore quotes TOKENS PER QUOTE, and MOONA quotes QUOTE PER TOKEN — the reciprocal:
 *
 *     (sqrtPriceX96 / 2^96)^2 = tokens / quote        so       quote / tokens = 2^192 / sqrtPriceX96^2
 *
 * Scaled by `10^tokenDecimals` to match `priceX18`, which is the SAME scaling for the same reason: a price
 * is quoted per WHOLE token, not per unit.
 *
 * ── WHY IT IS NOT RECONSTRUCTED FROM THE SWAP AMOUNTS ──
 *
 * `priceX18(quote, tokens, decimals)` on a swap's own deltas gives the AVERAGE execution price, which is
 * not the marginal price at either end of the fill. The curve rows carry true marginal endpoints folded
 * from reserves, and a v4 row that carried an average where the curve carries a marginal would put two
 * different quantities in the same column — the class of defect `price.ts` documents,
 * where mixing two fee bases inverted a candle's colour.
 *
 * Multiplication happens before division so no precision is thrown away, and `2^192 * 10^18` against a
 * squared `uint160` stays comfortably inside bigint. Zero is returned rather than a nonsense price for an
 * out-of-domain input, exactly as `priceX18` does.
 */

const Q96 = 1n << 96n;
const Q192 = Q96 * Q96;

export function priceX18FromSqrtPriceX96(sqrtPriceX96: bigint, tokenDecimals: number): bigint {
  if (sqrtPriceX96 <= 0n || !Number.isSafeInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 36) {
    return 0n;
  }
  return (Q192 * 10n ** BigInt(tokenDecimals)) / (sqrtPriceX96 * sqrtPriceX96);
}

/** Integer square root, floor (Newton). */
export function isqrt(value: bigint): bigint {
  if (value < 0n) throw new RangeError('negative');
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + value / x) / 2n; }
  return x;
}

/**
 * The inverse of `priceX18FromSqrtPriceX96`, in the same orientation: a pool sqrt price DERIVED from a stored `priceX18`,
 * for a caller that holds a stored `priceX18` but not the swap's
 * `sqrtPriceX96` (for example to compute the locked liquidity, see locked-liquidity.ts).
 *
 * ── THE ERROR BOUND ──
 *
 * `p = floor(2^192 * 10^d / s^2)` gives `X/(p+1) < s^2 <= X/p` (`X = 2^192 * 10^d`), and this returns `isqrt(X/p)`: never
 * below the true `s`, and above it by a relative `sqrt(1 + 1/p) - 1 < 1/(2p)` at most (plus one unit of the floor). Both
 * locked amounts move with `s` to the first order (token side with `s - sqrtLower`, ETH side with `1/s - 1/sqrtUpper`, the
 * bound terms a few units each), so a derived composition is within `1/(2p)` relative of the exact one, plus a unit. At a
 * real MOONA graduation price `p` is 2.88e10 (relative error ~2e-11); it only nears display precision (1e-4) for a price
 * below 5,000 wei per whole token, a ~6e6-fold fall. `derivedRelativeErrorBound` states it per step.
 */
export function sqrtPriceX96FromPriceX18(priceX18: bigint, tokenDecimals: number): bigint | null {
  if (priceX18 <= 0n || !Number.isSafeInteger(tokenDecimals) || tokenDecimals < 0 || tokenDecimals > 36) return null;
  const sqrt = isqrt((Q192 * 10n ** BigInt(tokenDecimals)) / priceX18);
  return sqrt > 0n ? sqrt : null;
}

/** The documented relative error bound of a composition at a price derived from `priceX18`, as a number (`1/(2p)`). */
export function derivedRelativeErrorBound(priceX18: bigint): number {
  return priceX18 > 0n ? 1 / (2 * Number(priceX18)) : Number.POSITIVE_INFINITY;
}

/** A launch's price inputs, as an indexed launch row carries them. */
export interface MarketPriceInputs {
  /** `true` once the curve has handed over. The STAGE decides the venue, not the presence of a price. */
  readonly graduated: boolean;
  /** The pool's last observed sqrt price, or null before its first swap. */
  readonly poolSqrtPriceX96: bigint | null;
  /** The curve's pricing legs and its phantom quote. Null before the fold is seeded. */
  readonly phantomQuote: bigint;
  readonly pricingQuote: bigint | null;
  readonly pricingTokens: bigint | null;
  readonly tokenDecimals: number;
}

/**
 * What one launch token is worth right now, quote-per-token in 1e18 — from whichever venue is trading.
 *
 * ── WHY THE STAGE DECIDES, AND NOT THE PRESENCE OF A POOL PRICE ──
 *
 * The curve stops trading the moment a token graduates, so its `pricingQuote`/`pricingTokens` freeze at the
 * last curve fill and stay there for ever. Reading them for a graduated token gives a price that never
 * moves again while the pool trades underneath — not stale so much as wrong, because it describes a venue
 * that is closed, and it fails silently because a frozen price looks like a quiet market.
 *
 * Conversely a curve-stage row carrying a pool price would mean the projection disagreed with itself, so
 * the stage is the discriminator in both directions.
 *
 * ── THE TWO FALLBACKS ARE NOT DEFENSIVE PADDING ──
 *
 * Between `Graduated` and the pool's first swap there is no sqrt price to read, and the last curve price is
 * the honest answer then: it is the most recent price that actually happened. And a zero out of the
 * conversion is an out-of-domain pool state, not a free token, so it falls back rather than publishing a
 * price of nothing.
 *
 * Returns null when neither venue can be priced, which a caller must render as unknown rather than as zero.
 *
 * ── ONE SELECTION ──
 *
 * Two copies of this selection would let a headline price and a portfolio mark disagree about the same token, each
 * internally consistent — the same reason the conversion above is shared.
 */
export function marketPriceX18(inputs: MarketPriceInputs): bigint | null {
  const pool = inputs.graduated && inputs.poolSqrtPriceX96 !== null
    ? priceX18FromSqrtPriceX96(inputs.poolSqrtPriceX96, inputs.tokenDecimals)
    : null;
  if (pool !== null && pool > 0n) return pool;

  const { pricingQuote, pricingTokens } = inputs;
  if (pricingQuote === null || pricingTokens === null || pricingTokens <= 0n) return null;
  return ((inputs.phantomQuote + pricingQuote) * 10n ** BigInt(inputs.tokenDecimals)) / pricingTokens;
}
