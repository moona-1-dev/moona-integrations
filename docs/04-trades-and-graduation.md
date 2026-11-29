# 04 Trades and graduation

How to index every trade of a token as one continuous market, from the first curve buy through the Uniswap v4 pool.
Runnable form: [`examples/04-index-trades.ts`](../examples/04-index-trades.ts) (`normalizeTrades` is the pure core of it).

## One market, two venues

| Phase | Venue | Trade events | Key to the market |
| --- | --- | --- | --- |
| Curve | `MoonaCurve` (one per launch) | `Bought`, `Sold` | the curve address |
| Pool | Uniswap v4 `PoolManager`, one pool per graduated token | the PoolManager's `Swap`, paired with the hook's `TradeFeeCharged` | the pool id, learned from `MoonaGraduator.Graduated(curve, ...)` |

The market's key is the **curve address** throughout. The curve address ties the two phases together: the graduator's
`Graduated` event names both the `curve` and the `poolId`.

## The transition

Graduation happens inside the buy that fills the curve. In that one transaction:

1. the crossing buy is clamped so the curve tops out at its graduation threshold; the excess ETH is returned to
   `msg.sender` (`Bought.refund`), and `Bought.quoteIn` is already net of that refund;
2. the curve emits `Graduated(quoteSeeded, tokensSeeded)`; `tokensSeeded` includes tokens the graduator then burns;
3. `MoonaGraduator` emits `Graduated(curve, token, poolId, sqrtPriceX96, quoteSeeded, quoteDust, tokensSeeded, tokensBurned, liquidity)`.
   This is the **post-graduation discovery event**: it gives the pool id, the opening price and the seed;
4. `MoonaHook` opens the pool guard (`PoolGuardOpened`) and records the launch's fee rates (`PoolFeeRatesRecorded`);
   `MoonaLocker` mints the locked position (`PositionMinted`).

From then on `buy` and `sell` on the curve revert with `CurveGraduated`. The graduated pool is native ETH (`currency0`) /
token (`currency1`), LP fee 0, tick spacing 200, hook `MoonaHook`; `MoonaHook.poolId(key)` and the `poolId` in `Graduated` are
`keccak256(abi.encode(poolKey))`. Get the key from `MoonaLocker.positionOf(token)`.

Stitch rule: keep one history per curve. Every trade up to and including the crossing buy is a curve trade; every swap of
the pool id that `Graduated` named is a pool trade. Order across the boundary by `(blockNumber, logIndex)`. This repository
does **not** claim that the last curve price equals the pool's opening price: the pool opens at `Graduated.sqrtPriceX96`, and
the protocol's own price series simply continues on the pool from that price.

Do not admit pool swaps by address alone: the PoolManager serves every v4 pool on the chain. Admit a `Swap` only when its
`id` equals a pool id that a registered graduator emitted. In `eth_getLogs` that is a cheap filter, since `id` is indexed.

## Curve trades

`Bought(buyer, recipient, quoteIn, tokensOut, baseFee, creatorTax, windowTaxRemoved, refund)` and
`Sold(seller, recipient, tokensIn, quoteOut, baseFee, creatorTax)`.

- `buyer` is `msg.sender`; `recipient` received the tokens. `seller` is the token owner, also on a delegated sale
  (`SellAuthorizationUsed` records who paid for it).
- Trade value: a buy's `quoteIn` is what the buyer sent, fees included and refund excluded; a sell's `quoteOut` is what the
  seller received, fees already taken.
- What moved the price is different, on both sides: a buy put `quoteIn - baseFee - creatorTax - windowTaxRemoved` into the
  reserve; a sell took `quoteOut + baseFee + creatorTax` out. Candle and price code must use these reserve legs, not the trade
  values, or a spread of the fee legs appears in each direction with no trade behind it.

## Pool trades

`Swap(id, sender, amount0, amount1, sqrtPriceX96, liquidity, tick, fee)` is Uniswap's event, in the swapper's frame:
a buy has negative `amount0` (ETH in) and positive `amount1` (tokens out); a sell the reverse.

Two MOONA facts the `Swap` event hides, both from the hook:

- **The ETH fee.** The pool's LP fee is 0; the hook charges `baseFeeBps + creatorTaxBps` of the ETH side in native ETH, as a
  hook delta that `Swap.amount0` does not include. `TradeFeeCharged(poolId, buy, exactInput, poolEth, traderEth, baseFee,
  creatorTax)` follows its own `Swap` in the same transaction, once per processed swap, even when the fee is 0.
  `poolEth` equals the Swap's ETH; `traderEth = poolEth + fee` on a buy and `poolEth - fee` on a sell. Pair them by
  transaction, side and `poolEth`, take the first unpaired fee event after the swap, and reject a pair that does not
  reconcile (`v4HookFeeReconciles` in `vendor/core/v4-swap.ts`). The trader's ETH is `traderEth`.
- **The guard burn.** For the first seconds of a pool's life a share of a buy's token output is burned by the hook
  (`GuardShareBurned(poolId, rawOutput, burned, elapsed)`). The Swap's `amount1` is the **gross** `rawOutput`; the buyer received
  `rawOutput - burned`. Pair by `rawOutput == amount1`. Sells are never guarded.

For price, candles and the next swap's "before" price, use the Swap's own amounts and `sqrtPriceX96` (the pool's basis);
for what a user paid, received or was charged, use the paired fee and burn events.

## Whose trade is it

A venue records its counterparty, which is not always the person.

- Ordinary trade: the curve's `buyer` / `seller`, or for a pool swap the transaction sender (`Swap.sender` is often a router).
- The executing contract (the version's `rhReceiver` for Base buys, `intentRouter` for Base sells; not to be confused with the
  executor account that submits the call, [07](07-cross-chain.md)) is the counterparty of a cross-chain execution. The person is
  named by the receiver's `Bought.buyer` or the router's `SellExecuted.seller` in the same transaction, after the venue event,
  and the request id comes with it. Until then the trader is unknown, and a row must say so instead of crediting the contract
  or the relayer. See [07](07-cross-chain.md).
- **A Base request is not a second trade.** Count only the execution on Robinhood Chain.

## Rows to keep

Keep the Creator Buy apart from public trades: it has no `Bought`, and volume and public trade counts exclude it. Keep burns
by their one signal, `Transfer(from, 0x0, value)` on the token: there is no `Burned` event, and burns also happen at
graduation (the graduator's remainder) and by any holder at any time.

## Fee collection logs: do not double count

Collecting pool revenue emits several logs in one transaction. `MoonaLocker.FeesCollected` and `MoonaCollector.FeesCollected`
share a name and are two different events for one collection; the collector's `realised` is a packed v4 balance delta,
never a quantity. `HookFeesSettled` marks a settlement of trading fees; an all-zero `FeesSettled` is a no-op. Trading fees
are known from `TradeFeeCharged`, settled from `HookFeesSettled`, and must never be summed together.

## What the tests cover

`test/curve-phase.test.ts` folds a buy and a sell from the protocol's curve-math vectors; `test/post-graduation.test.ts`
reconstructs the recorded graduation's pool id and locked position, pairs swaps with fee and burn events using the
protocol's own test figures, and builds candles across the boundary.
