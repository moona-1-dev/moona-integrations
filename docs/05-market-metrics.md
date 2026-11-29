# 05 Market metrics

Price, market cap, liquidity, volume and candles, defined the way MOONA's own indexer and app compute them. Runnable form:
[`examples/05-market-metrics.ts`](../examples/05-market-metrics.ts).

Everything is in ETH wei or 1e18 fixed point. **Price** is wei per *whole* token, scaled by 1e18 (`priceX18`). These are
display and analytics figures, never transaction quotes: quote with the contracts ([06](06-building-transactions.md)).

> **Market cap, as implemented.** The definition below is exactly what the protocol's contracts, indexer and app compute today.
> Valuation semantics are subject to a separate product decision; any change will be recorded in the [CHANGELOG](../CHANGELOG.md).

## Price

The stage picks the venue; the presence of a pool price does not.

- **Curve:** the marginal price of the reserves, `(phantomQuote + trackedQuote) * 10^decimals / trackedTokens`, which is
  `getReserves()` priced per token. `phantomQuote` is an immutable virtual reserve, not ETH.
- **Pool (graduated):** from the pool's `sqrtPriceX96`. v4 quotes token per ETH; MOONA quotes ETH per token, so the price is
  the reciprocal: `2^192 * 10^decimals / sqrtPriceX96^2`. Getting this backwards yields a price that is upside down.
- Between graduation and the pool's first swap there is no swap price: the opening price in the graduator's `Graduated`
  event is the latest known price. A zero conversion is an out-of-domain state, not a free token.
- Never price a graduated token from the frozen curve reserves: the curve stops moving at graduation.

`marketPriceX18` in `vendor/core/pool-price.ts` is the protocol's own selection; the example uses it unchanged.

Per-trade prices (marginal, before and after a fill):

- **Curve fills:** fold the reserves. Seed the state right after the launch transaction (see below), then apply each fill:
  a buy adds `quoteIn - baseFee - creatorTax - windowTaxRemoved` to the quote reserve and removes `tokensOut`; a sell removes
  `quoteOut + baseFee + creatorTax` and adds `tokensIn`.
- **Pool fills:** the Swap's own `sqrtPriceX96` after the fill; the "before" price is the previous swap's, seeded at
  graduation from `Graduated.sqrtPriceX96`.

**Seed of the curve fold.** `trackedQuote` starts at 0 and `trackedTokens` at `totalSupplyAtLaunch - reservedTokens`; the
Creator Buy then adds its net quote and removes its tokens. So the state after the launch transaction is
`q = phantomQuote + creatorAllocationNetQuote`, `t = totalSupplyAtLaunch - reservedTokens - creatorAllocationTokens`, all
immutables plus the `Launched` event. The tests check this against the protocol's allocation vectors. Check your fold
against `getReserves()` at the head while the curve is live; they must agree exactly.

## Market cap

`marketCapWei = priceX18 * totalSupply() / 10^decimals`, truncating, in ETH wei, **in every phase**: the token's current
`totalSupply()` (supply only falls, through burns) times the current price, which is the curve's marginal price before
graduation and the Uniswap v4 pool's price after it. No circulating-supply figure and no fully diluted value is computed. The
protocol does not define circulating supply (whether permanently locked liquidity, unvested Creator Buy tokens and protocol
inventory count as circulating), and it states that a fully diluted value is not a MOONA concept: supply can never grow.
Valuation semantics are subject to a separate product decision; any change will be recorded in the [CHANGELOG](../CHANGELOG.md).

**At graduation, the figure falls with no trade behind it.** Before graduation `totalSupply()` is the whole original mint,
including the share the curve reserves and its unsold inventory. The buy that crosses the threshold graduates the curve in the same
transaction: part of that supply is seeded into the locked pool position and **the rest is burned**, at an unchanged price (the pool
opens at the curve's last price). With the protocol's reference parameters (1.68 ETH virtual reserve, 4.2 ETH threshold, no Creator
Buy), the protocol's supply-split tests record, as shares of the initial supply, 51.02 % sold on the curve, 14.58 % seeded into the
pool and **34.40 % burned**, so the supply falls to 65.60 % of the mint. At the same price the figure therefore falls from about
28.8 ETH (the end-of-curve price times the full mint) to about 18.9 ETH (the same price times the post-burn supply). The first
value is reached by the crossing buy's own step and is what a replay of that step uses: the live indexed figure switches to the
pool's opening price and the post-burn supply with the graduation transaction, so it is read as approaching 28.8 ETH and then 18.9 ETH.
With a Creator Buy the curve's state and the shares shift; the burn is whatever the graduation transaction leaves unseeded.

**What burns supply** (the contracts' complete list; no curve trade burns tokens and no ETH is burned):

- the graduation transaction burns everything the graduator holds that is not seeded into the pool (the reserved share, the unsold
  curve inventory, rounding slack, any donated balance); before handing over, the curve also burns tokens gifted to it;
- an exact-input v4 buy in the first seconds of the pool burns a decaying share of the buyer's token output
  (`GuardShareBurned`): `9900 >> floor(t * 14 / 5)` basis points for `t` whole seconds after the pool opens, which is 24.75 % at 1 s,
  3.09 % at 2 s, 0.38 % at 3 s and 0.04 % at 4 s, and nothing from 5 s; a buy in the pool's first second, and an exact-output buy
  before 5 s, revert;
- the fee escrow burns the token side of a locked-position collection (only donated tokens, since the pool's LP fee is 0);
- any holder can burn their own tokens (`burn`, `burnFrom`).

Every burn is a standard `Transfer` to the zero address. Read the current supply from `totalSupply()`, or count
`Transfer(from != 0, to == 0)`. Do not sum the per-mechanism event fields (`tokensBurned`, `guardTokensBurned`,
`tokenSideBurned`): they are provenance, not an exhaustive list.

## Liquidity

- **Curve phase:** the real ETH in the reserve, `trackedQuote`, against `graduationThreshold`; progress is their ratio. The
  phantom quote is not liquidity.
- **Pool phase:** MOONA's locked position is the pool's only liquidity (the hook refuses every other liquidity add). It is
  one full-range position of constant liquidity `L` (from `Graduated.liquidity`) that is never removed. Its ETH and token
  amounts at a pool price follow from `L`, the full-range ticks for the pool's tick spacing and Uniswap's own amount
  formulas, rounded down (`lockedPosition`, `lockedAmountsAt` in `vendor/core/locked-liquidity.ts`).
- Check before publishing: at the opening price the position must equal the graduation seed to within one unit
  (`seedReconciles`). The example refuses a figure that does not reconcile. It excludes uncollected donations.

## Volume

The sum of public trades' trade value: ETH paid on buys (fees included) plus ETH received on sells (fees taken). Across the
two venues that means `quoteIn` / `quoteOut` on the curve and `traderEth` on the pool, never the Swap's `amount0`. The Creator
Buy is not a public trade. The sum is raw: it includes wash trades. A window is `timestamp >= now - seconds`, inclusive.

## Candles

Two forms, both in the protocol's own code.

**One-second candles** (the indexer's candle table). One candle per second that contains a trade; empty seconds have no
candle. Within a second, in chain order: open is the first fill's price, close the last, high and low the extremes, volume the
sum of tokens, plus a trade count. A fill's price is the **reserve movement per token** on both sides, so sides sit on one
basis: `reserveQuote * 10^decimals / reserveTokens`, where the curve legs are as above and the pool legs are the Swap's own
`amount0` and `amount1`. (The pool candle uses the Swap's gross token amount, including any guard burn, and the pool's ETH
without the hook's fee.) Higher resolutions are aggregated from these.

**Per-transaction bars** (the chart's unit). One bar per transaction hash: open is the marginal price before the
transaction's first fill, close the price after its last fill, high and low the extremes of every fill's endpoints (a
constant-product price is monotone through a fill, so the endpoints are the exact range). A transaction holding a buy and a
sell is `mixed`. Colour is `close` against `open`, never the trade side. If any fill of a transaction has no price, the whole
transaction is dropped, never drawn partially.

## Fees in one place

From the contracts; each version's own economics are returned by `MoonaFactory.previewLaunchEconomics()` and a launch's rates
by its curve (`baseFeeBps()`, `creatorTaxBps()`).

| Fee | Where | Rule |
| --- | --- | --- |
| Base fee | every buy and sell, curve and pool | 100 bps in V1's reviewed parameters; 70 % to the creator and 30 % to the protocol |
| Creator tax | every buy and sell | 0 to 300 bps, chosen at launch; base fee plus tax at most 400 bps (`MAX_TOTAL_TRADE_FEE_BPS`) |
| Launch Protection (window tax) | buys only, on the curve, first seconds | `9900 >> floor(t * 14 / 5)` bps for `t` seconds after launch, zero from 5 s; capped so the buyer keeps at least 1 % |
| Creation fee | once, at launch | `creationFeeWei()` of the factory; on top of any Creator Buy |
| Pool trading fee | pool buys and sells | the same base fee and creator tax, charged in native ETH by the hook; the pool's LP fee is 0 |
| Uniswap protocol fee | pool swaps | controlled by a third party; the protocol's documentation notes up to 0.1 % per direction on top |

Before graduation the base fee accrues as a credit in the factory (70/30 between creator and protocol) and the creator tax
is paid to the creator when fees are collected. After graduation the hook accrues the ETH fee until a permissionless collect
flushes it to the fee escrow. No trading fee is burned.

## V1 reviewed parameters

From the protocol's V1 economics file; the authoritative values are each factory's `previewLaunchEconomics()`.

| Parameter | Value |
| --- | --- |
| Supply | 1,000,000,000 tokens (`1e27` base units, 18 decimals), minted once to the curve |
| Virtual quote reserve | 1.68 ETH |
| Graduation threshold | 4.2 ETH of net ETH in the curve (`trackedQuote`) |
| Tokens reserved for the pool | `supply * phantom / (phantom + threshold)`, rounded down |
| Creator Buy | up to 200 bps of supply; linear release over 72 hours, no cliff |
| Creation fee | 0.003 ETH (3,000,000,000,000,000 wei) is the planned value; `creationFeeWei()` governs |

The reserved-token figure and every rounding rule are in `CurveMath`; quotes round in the curve's favour (outputs down,
costs up). Do not reimplement the curve to quote: call `previewBuy` and `previewSell`.
