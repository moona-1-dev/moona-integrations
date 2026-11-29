/**
 * The Uniswap v4 PoolManager `Swap` event, and its deltas in MOONA's orientation.
 *
 * ── THE FEE LEG ──
 *
 * The `Swap` event is the pool's side. With the ETH-fee `MoonaHook` the trader's side differs by the launch's whole fee,
 * which only the hook's `TradeFeeCharged` states; `v4TraderFill` pairs the two and `v4HookFeeReconciles` checks the event's
 * own arithmetic. Code that reads a wallet's own fill applies the same pairing rule.
 */
export const poolManagerSwapAbi = [
  {
    type: 'event',
    name: 'Swap',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'id', type: 'bytes32' },
      { indexed: true, name: 'sender', type: 'address' },
      { indexed: false, name: 'amount0', type: 'int128' },
      { indexed: false, name: 'amount1', type: 'int128' },
      { indexed: false, name: 'sqrtPriceX96', type: 'uint160' },
      { indexed: false, name: 'liquidity', type: 'uint128' },
      { indexed: false, name: 'tick', type: 'int24' },
      { indexed: false, name: 'fee', type: 'uint24' },
    ],
  },
] as const;

export type V4SwapDirection = 'buy' | 'sell';

/**
 * PoolManager deltas in MOONA's quote-asset-per-token orientation. MOONA's qualified pools are currency0 = native
 * quote and currency1 = token, and the deltas are the swapper's: a buy pays quote (negative amount0) and receives
 * tokens (positive amount1); a sell has the opposite signs. The event has no MOONA fee split.
 */
export function normalizeV4Swap(amount0: bigint, amount1: bigint): { side: V4SwapDirection; quote: bigint; tokens: bigint } | null {
  if (amount0 < 0n && amount1 > 0n) return { side: 'buy', quote: -amount0, tokens: amount1 };
  if (amount0 > 0n && amount1 < 0n) return { side: 'sell', quote: amount0, tokens: -amount1 };
  return null;
}

/**
 * A `MoonaHook.TradeFeeCharged`: the launch's trading fee the hook charged in native ETH on one swap.
 *
 * With the ETH-fee hook the pool's LP fee is 0 and the hook takes the launch's rate as a hook delta, which the
 * PoolManager's `Swap` event does not include: `Swap.amount0` is the POOL's ETH (`poolEth`). The hook emits this once per
 * swap it processes, after that swap's `Swap` (the fee is written in `afterSwap`) and before any `GuardShareBurned`, with
 * `traderEth` = `poolEth + fee` on a buy (what the trader paid) and `poolEth - fee` on a sell (what the trader received).
 */
export interface V4HookTradeFee {
  readonly buy: boolean;
  readonly poolEth: bigint;
  readonly traderEth: bigint;
  readonly baseFee: bigint;
  readonly creatorTax: bigint;
}

/**
 * Whether a `TradeFeeCharged`'s figures reconcile with each other exactly as `MoonaHook._accrue` writes them: no negative
 * leg, and `traderEth` is `poolEth` plus the fee on a buy, minus it on a sell (a sell's fee never exceeds what it produced,
 * `HookFeeExceedsOutput`). A false answer is not a rounding question: the event is not one the deployed hook emits.
 */
export function v4HookFeeReconciles(fee: V4HookTradeFee): boolean {
  if (fee.poolEth < 0n || fee.traderEth < 0n || fee.baseFee < 0n || fee.creatorTax < 0n) return false;
  const total = fee.baseFee + fee.creatorTax;
  return fee.buy ? fee.traderEth === fee.poolEth + total : total <= fee.poolEth && fee.traderEth === fee.poolEth - total;
}

/**
 * The TRADER's side of one v4 swap of an ETH-fee-hook pool: the normalized swap (`normalizeV4Swap`, the pool's side) paired
 * with that swap's own `TradeFeeCharged`. `quote` becomes what the trader paid (buy) or received (sell); the token leg is
 * the swap's (the fee never touches it; a guard burn is a separate event); the fee legs are itemised.
 *
 * Null when the event is not this swap's (another side, or a `poolEth` that is not the swap's ETH) or does not reconcile
 * (`v4HookFeeReconciles`). The price the pool moved at stays the swap's: the fee is charged to the trader, not to liquidity.
 */
export function v4TraderFill(
  swap: { side: V4SwapDirection; quote: bigint; tokens: bigint },
  fee: V4HookTradeFee,
): { side: V4SwapDirection; quote: bigint; tokens: bigint; baseFee: bigint; creatorTax: bigint } | null {
  if (fee.buy !== (swap.side === 'buy') || fee.poolEth !== swap.quote || !v4HookFeeReconciles(fee)) return null;
  return { side: swap.side, quote: fee.traderEth, tokens: swap.tokens, baseFee: fee.baseFee, creatorTax: fee.creatorTax };
}
