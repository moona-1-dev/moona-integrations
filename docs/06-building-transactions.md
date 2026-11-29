# 06 Building transactions

How to quote and build CREATE, BUY and SELL on Robinhood Chain. Runnable form:
[`examples/03-quote-and-build.ts`](../examples/03-quote-and-build.ts), which prints calldata and never signs or sends.

Function and error signatures are in [`abis/`](../abis/); this page gives the rules around them.

## Quote from the contract

MOONA publishes no quote library. The quote is the contract.

- Before graduation: `MoonaCurve.previewBuy(quoteIn)` returns tokens out, the fee split, any graduation refund and whether the
  buy graduates the curve; `previewSell(tokensIn)` returns ETH out and the fee split. The preview includes the current
  Launch Protection rate. Quote and send in the same block range, and read at a block you know.
- After graduation: the chain's V4 Quoter (`registry external.v4Quoter`) runs the pool's hook in simulation, so its answer
  already contains MOONA's ETH fee and, inside the guard window, the burn. MOONA's own app does exactly this.
- All amounts round in the curve's favour: outputs down, costs up.

## BUY on the curve

`MoonaCurve.buy(minTokensOut, deadline, recipient)`, payable, `msg.value` is the ETH you spend.

- `minTokensOut` from `previewBuy` less your slippage; `deadline` an absolute timestamp compared with `block.timestamp`, so
  derive it from the chain's latest block, not your clock.
- **Name the user as `recipient`.** Before graduation `MoonaToken` allows transfers only to or from the curve (plus the
  Creator Buy release, burns and one cross-chain hop). A router or bot contract that buys to itself cannot move the tokens
  on; it can only sell them back to the curve. No contract can hold a user's tokens before graduation.
- The buy that crosses the graduation threshold is filled up to it and the excess ETH is returned **to `msg.sender`**, not to
  `recipient`, in the same transaction.
- Every ETH payout (sale proceeds, a refund, a creator tax payment) is pushed with a 30,000-gas stipend. If the push fails
  the amount is credited and withdrawn with `claim()`. A contract that calls `buy` must accept ETH within that stipend or be
  able to call `claim()`. The curve's `receive()` reverts, so do not send it ETH directly.
- Reverts: `DeadlinePassed`, `PublicTradingNotOpen`, `CurveGraduated`, `SlippageExceeded(actual, minimum)`.

## SELL on the curve

`MoonaCurve.sell(tokensIn, minQuoteOut, deadline, recipient)`.

- The curve pulls the tokens with `transferFrom`: the seller must first `approve(curve, amount)` on the token. `MoonaToken`
  has no `permit`.
- A sell is never paused, owner-checked or Launch-Protection-taxed.
- `sellWithAuthorization(authorization, signature)` lets anyone submit a sale the seller signed, and pay its gas. Everything is
  in the signature; the **approval is still required** (approve the curve, never the submitter). EIP-712 domain: name
  `MoonaCurve`, version `1`, chain 4663, verifying contract the curve. Signatures are 65-byte ECDSA with a low `s`, from an
  EOA or an EIP-7702-delegated EOA; contract wallets (ERC-1271) are not accepted here and sell with `sell`. Nonces are an
  unordered bitmap (`sellNonceUsed`, `invalidateSellNonces`).

## CREATE

`MoonaFactory.launchAndAllocateWithMetadata(name, symbol, metadataURI, metadataHash, creatorTaxBps, allocationBps, userSalt)`
on a version whose registry entry has `metadataURI: true`; otherwise `launchAndAllocate` without the URI. The example picks
the newest `active` version.

- `msg.value` must equal `creationFeeWei()` plus the Creator Buy's cost. Neither is a budget: a wrong amount reverts, below
  the creation fee with `CreationFeeNotCovered`, above it with `AllocationPaymentNotExact(sent, required)`.
- With `allocationBps` 0 the cost is the creation fee alone. For a Creator Buy, **read the exact cost from the contract**:
  simulate the launch with only the creation fee attached; the curve answers `AllocationPaymentNotExact` and `required` is the
  cost. Override the sender's balance for that `eth_call` so it need not hold the fee. `quoteCreatorBuy` in the example does this.
- `creatorTaxBps` is 0 to 300. `allocationBps` is 0 to the version's `creatorAllocationMaxBps` (200 in V1's parameters).
- `userSalt` must differ for each launch of the same creator that has a Creator Buy (`VaultSaltAlreadyUsed`).
- `metadataURI` must be `ipfs://` and a lower-case base32 CIDv1; `metadataHash` is the keccak-256 of the document bytes
  ([03](03-token-data.md#metadata)).
- The launch reverts `NewLaunchesClosed` on a version closed to new launches.

## After graduation: Uniswap v4

The curve reverts `CurveGraduated`. Trade the pool through the Universal Router
(`registry external.universalRouter`).

1. Pool key: `MoonaLocker.positionOf(token)`. The key is `(0x0 ETH, token, fee 0, tickSpacing 200, MoonaHook)`.
2. Quote: `V4Quoter.quoteExactInputSingle` with the four-field parameter `(poolKey, zeroForOne, exactAmount, hookData)`;
   `zeroForOne` is true for a buy.
3. A buy sends the ETH as `msg.value`. A sell first needs the token approved to Permit2 and Permit2's
   `approve(token, universalRouter, amount, expiration)`.
4. Calldata for exact-input single swaps (`encodeExactInputSingle`, `examples/_shared/v4-external.ts`):

```text
execute(commands = 0x10, inputs = [abi.encode(actions, params)], deadline)
swap   = abi.encode(PoolKey, zeroForOne, amountIn, amountOutMinimum, minHopPriceX36 = 0, hookData = 0x)
buy    actions 0x06 0x0c 0x0f   params [swap, (ETH, amountIn),  (token, minOut)]   value = amountIn
sell   actions 0x06 0x0f 0x0c   params [swap, (ETH, minOut),    (token, amountIn)]  value = 0
```

This is the layout the MOONA app sends. The protocol repository describes it as MOONA's working encoding, exercised on a
local fork of Robinhood Chain, **not** as a Uniswap specification, and the fork run does not discriminate this six-field tuple
from a five-field one because both its swaps have native ETH as `currency0`. Treat it as such and test against the live router.

Pool rules that change what you build:

- **Pool guard.** A buy in the pool's opening second reverts (`BuysBlockedInTheInitialisationSecond`, wrapped in the
  PoolManager's own revert). For the next seconds the hook burns a share of a buy's token output (`guardShareBps(elapsed)`);
  exact-output buys revert until 5 seconds. Sells are untouched. `MoonaHook.initialisedAt(poolId)` says when the pool opened.
- **ETH fee.** `baseFeeBps + creatorTaxBps` of the ETH side, in native ETH, on every buy and sell. Exact-input buys pay it on the
  ETH in; sells pay it on the gross ETH out. Exact-input buys and exact-output sells must fill completely or revert with
  `PartialFill`.
- **Liquidity.** No account but `MoonaLocker` can add liquidity (`LiquidityAddRefused`), including through routers and the
  position manager.
- A hook revert reaches you wrapped by the PoolManager's error. Decode with the hook's ABI.

## Fees and slippage

Fees are defined in [05](05-market-metrics.md#fees-in-one-place). Slippage and deadline are **your** policy: the contracts take
an absolute `minOut` and an absolute `deadline` and know nothing of percentages. The example's defaults, 1 % (100 bps) and
300 seconds, are the MOONA app's defaults, not protocol values. `minimumOut` floors `quote * (10000 - bps) / 10000` and refuses a
zero minimum.

## Native ETH and WETH

On Robinhood Chain the quote asset is **native ETH** in every same-chain trade: no wrapping, no WETH approval, `msg.value` in,
ETH out. WETH appears only on the cross-chain path: the ingress funds in an ERC-20 recorded in the registry as `sourceAsset`
(WETH on Base), and the receiver, router and refund escrow expose the wrapped asset they use (`MoonaRHReceiver.weth()`,
`MoonaIntentRouter.originWETH()` and `destinationWETH()`, `MoonaRefundEscrow.asset()`). The registry holds no WETH address for
Robinhood Chain: read it from those getters.

## Errors

Decode revert data with the contract's ABI (`decodeErrorResult`). The factory's, curve's, token's and hook's custom errors are
in their ABI files; the table the protocol documents for integrators is the subset above.
