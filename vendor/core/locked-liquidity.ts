/**
 * MOONA LOCKED LIQUIDITY: what MOONA's OWN locked Uniswap v4 position holds at a pool price.
 *
 * ── WHAT IT IS, AND WHAT IT IS NOT ──
 *
 * At graduation `MoonaLocker.mintPosition` adds ONE full-range position of liquidity `L` to the canonical pool and never
 * removes it: the only other call it makes is `collectFees`, whose `liquidityDelta` is a literal 0 (`MoonaLocker.sol`).
 * So `L` (`MoonaGraduator.Graduated.liquidity`, cross-checked by `MoonaLocker.PositionMinted`) is constant for ever, and
 * the position's ETH and token amounts are a pure function of the pool price. This module computes them.
 *
 * On a hook with permission mask 0x38CC (the ETH-fee hook, see v4-pool.ts) only MoonaLocker can add liquidity, so this is the
 * pool's whole liquidity. On a legacy hook (mask 0x30C4) third parties may add positions, and those are not counted here. It
 * excludes uncollected donations: they accrue outside the principal and are realised by a collect. With the ETH-fee hook the
 * LP fee is 0, and the trading fee is charged in ETH by the hook and never accrues to the position.
 *
 * ── THE ARITHMETIC IS UNISWAP'S, EXACTLY ──
 *
 * `positionAmounts` is v4-core's `Pool.modifyLiquidity` amount selection with `SqrtPriceMath.getAmount0Delta` /
 * `getAmount1Delta` rounding DOWN, which is what the pool would pay the owner for removing `L`: currency0 (native ETH,
 * which sorts below every token, so always currency0) from the price up to the upper bound, currency1 (the launch token)
 * from the lower bound up to the price. The bounds are `V4PoolMath.canonicalFullRange(tickSpacing)` converted by
 * `TickMath.getSqrtPriceAtTick`, ported below with its constants pinned by an independent high-precision derivation in
 * the protocol's own tests (the contracts deliberately avoid transcribing it, see `V4PoolMath.sol`; a display figure
 * may, because those tests pin every constant and the graduation seed reconciles to the wei).
 *
 * ── THE TICK SPACING COMES FROM THE CANONICAL POOL ID ──
 *
 * The spacing is a `MoonaGraduator` immutable that a launch's indexed data does not carry. It does not need a chain read:
 * `poolId = keccak256(abi.encode(PoolKey))` and every other field of the key is known (native ETH, the token, the key's
 * fee as the graduator wrote it for that hook (`v4PoolFee`: 0 with the ETH-fee hook, the launch's rate with a legacy
 * hook), the version's hook; see v4-pool.ts), so exactly one spacing
 * reproduces the indexed id. `tickSpacingOfPool` finds it over v4's whole spacing domain, or returns null and nothing is
 * computed.
 *
 * ── THE GRADUATION SEED IS THE CHECK ──
 *
 * At the opening price the composition must equal the seed `Graduated` reports, which the pool computed for the same `L`
 * and bounds rounding UP (an owed amount) where this rounds DOWN (a paid one): each side differs by 0 or 1 unit, never
 * more. `seedReconciles` states that rule; read-time callers refuse a figure whose seed does not reconcile.
 */
import { v4PoolId, v4PoolKey } from '@moona/chain/v4-pool';

const Q96 = 1n << 96n;
const MAX_UINT256 = (1n << 256n) - 1n;

/** v4-core `TickMath`: the tick domain and the spacing domain (`MIN_TICK_SPACING = 1`, `MAX_TICK_SPACING = type(int16).max`). */
export const MIN_TICK = -887_272;
export const MAX_TICK = 887_272;
export const MAX_TICK_SPACING = 32_767;

/** The 128.128 per-bit factors of `TickMath.getSqrtPriceAtTick`: `2^128 / 1.0001^(2^(i-1))`, bit 0 first. */
const TICK_FACTORS = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
] as const;

/** For the derivation test: the factors as the port uses them. */
export const SQRT_PRICE_TICK_FACTORS: readonly bigint[] = TICK_FACTORS;

/** `TickMath.getSqrtPriceAtTick`: `sqrt(1.0001^tick) * 2^96`, rounded up, exactly as the PoolManager computes it. */
export function sqrtPriceAtTick(tick: number): bigint {
  if (!Number.isSafeInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new RangeError(`tick ${tick} is outside the v4 domain`);
  const absTick = Math.abs(tick);
  let ratio = (absTick & 1) !== 0 ? TICK_FACTORS[0] : 1n << 128n;
  for (let bit = 1; bit < TICK_FACTORS.length; bit += 1) {
    if ((absTick & (1 << bit)) !== 0) ratio = (ratio * TICK_FACTORS[bit]!) >> 128n;
  }
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/** `V4PoolMath.canonicalFullRange`: the widest tick-aligned range, snapped inward (JS `%` takes the dividend's sign, as Solidity's). */
export function canonicalFullRange(tickSpacing: number): { readonly tickLower: number; readonly tickUpper: number } {
  if (!Number.isSafeInteger(tickSpacing) || tickSpacing <= 0) throw new RangeError(`tick spacing ${tickSpacing} is invalid`);
  return { tickLower: MIN_TICK - (MIN_TICK % tickSpacing), tickUpper: MAX_TICK - (MAX_TICK % tickSpacing) };
}

/** A position's token amounts, raw units: `quoteWei` is currency0 (native ETH), `tokenUnits` currency1 (the launch token). */
export interface PositionAmounts {
  readonly quoteWei: bigint;
  readonly tokenUnits: bigint;
}

/**
 * What a position of `liquidity` over `[sqrtLower, sqrtUpper]` holds at `sqrtPriceX96`, rounded DOWN (what removing it pays).
 * v4-core `Pool.modifyLiquidity`'s three cases, decided on the sqrt price: below the range it is all currency0, at or above
 * the upper bound all currency1, in between both.
 */
export function positionAmounts(liquidity: bigint, sqrtPriceX96: bigint, sqrtLower: bigint, sqrtUpper: bigint): PositionAmounts {
  if (liquidity < 0n || sqrtPriceX96 <= 0n || sqrtLower <= 0n || sqrtUpper <= sqrtLower) throw new RangeError('invalid position or price');
  const amount0 = (from: bigint, to: bigint) => ((liquidity << 96n) * (to - from) / to) / from; // getAmount0Delta, round down
  const amount1 = (from: bigint, to: bigint) => (liquidity * (to - from)) / Q96; // getAmount1Delta, round down
  if (sqrtPriceX96 <= sqrtLower) return { quoteWei: amount0(sqrtLower, sqrtUpper), tokenUnits: 0n };
  if (sqrtPriceX96 >= sqrtUpper) return { quoteWei: 0n, tokenUnits: amount1(sqrtLower, sqrtUpper) };
  return { quoteWei: amount0(sqrtPriceX96, sqrtUpper), tokenUnits: amount1(sqrtLower, sqrtPriceX96) };
}

/** The fields of a native/token PoolKey that are not its spacing. */
export interface PoolIdentity {
  readonly token: `0x${string}`;
  readonly hook: `0x${string}`;
  readonly fee: number;
}

const spacingCache = new Map<string, number | null>();

/**
 * The tick spacing whose PoolKey hashes to `poolId`, over v4's spacing domain `[1, MAX_TICK_SPACING]`; null when none does
 * (another hook, another fee rule, or not a native/token pool at all). Immutable per pool id, so the answer is cached.
 */
export function tickSpacingOfPool(poolId: string, identity: PoolIdentity): number | null {
  const key = `${poolId.toLowerCase()}:${identity.token.toLowerCase()}:${identity.hook.toLowerCase()}:${identity.fee}`;
  const cached = spacingCache.get(key);
  if (cached !== undefined) return cached;
  const wanted = poolId.toLowerCase();
  let found: number | null = null;
  try {
    for (let spacing = 1; spacing <= MAX_TICK_SPACING; spacing += 1) {
      if (v4PoolId(v4PoolKey({ ...identity, tickSpacing: spacing })) === wanted) { found = spacing; break; }
    }
  } catch { found = null; } // a zero token or hook, or a fee outside uint24: no native/token pool at all
  spacingCache.set(key, found);
  return found;
}

/** MOONA's locked position: its liquidity and its full-range bounds as sqrt prices. */
export interface LockedPosition {
  readonly liquidity: bigint;
  readonly tickSpacing: number;
  readonly tickLower: number;
  readonly tickUpper: number;
  readonly sqrtLower: bigint;
  readonly sqrtUpper: bigint;
}

/** The locked position of a pool, or null without a positive liquidity or a recoverable spacing. */
export function lockedPosition(input: PoolIdentity & { readonly poolId: string; readonly liquidity: bigint }): LockedPosition | null {
  if (input.liquidity <= 0n) return null;
  const tickSpacing = tickSpacingOfPool(input.poolId, input);
  if (tickSpacing === null) return null;
  const { tickLower, tickUpper } = canonicalFullRange(tickSpacing);
  return { liquidity: input.liquidity, tickSpacing, tickLower, tickUpper, sqrtLower: sqrtPriceAtTick(tickLower), sqrtUpper: sqrtPriceAtTick(tickUpper) };
}

/** The position's composition at a pool sqrt price. */
export function lockedAmountsAt(position: LockedPosition, sqrtPriceX96: bigint): PositionAmounts {
  return positionAmounts(position.liquidity, sqrtPriceX96, position.sqrtLower, position.sqrtUpper);
}

/**
 * The rounding tolerance of the seed check, per side: the mint rounds UP (owed) and the composition rounds DOWN (paid) over
 * the SAME exact quotient, so the two differ by 0 or 1 unit; anything else means the bounds or `L` are not the pool's.
 */
export const SEED_TOLERANCE_UNITS = 1n;

/** True when the composition at the opening price is the graduation seed within `SEED_TOLERANCE_UNITS` (and never above it). */
export function seedReconciles(atOpening: PositionAmounts, seed: { readonly quoteSeeded: bigint; readonly tokensSeeded: bigint }): boolean {
  const within = (paid: bigint, owed: bigint) => owed >= paid && owed - paid <= SEED_TOLERANCE_UNITS;
  return within(atOpening.quoteWei, seed.quoteSeeded) && within(atOpening.tokenUnits, seed.tokensSeeded);
}
