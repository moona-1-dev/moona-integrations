# 07 Cross-chain: Base users, initiation, settlement and request tracking

Runnable forms: [`examples/06-track-cross-chain.ts`](../examples/06-track-cross-chain.ts) (tracking), and, for initiating, [`examples/07-base-create.ts`](../examples/07-base-create.ts),
[`examples/08-base-buy.ts`](../examples/08-base-buy.ts) and [`examples/09-base-sell-sign.ts`](../examples/09-base-sell-sign.ts), which build or sign and never send; for settling and recovering, [11](11-independent-execution.md) and examples `10` to `13`.

> **Scope for integrators.** This page separates three things that are easy to confuse:
>
> 1. **Initiating** a Base-originated action. It is permissionless at the contract level: no MOONA signature, allowlist,
>    issued nonce or approval is needed, and every input is a public chain read, a public Across quote, or the caller's own
>    choice. A CREATE or BUY is one Base transaction; a SELL is one EIP-712 signature.
> 2. **Settling** it on Robinhood Chain. This needs an account with Robinhood Chain gas: anyone for a CREATE, the executor the
>    request names (or the buyer) for a BUY, the executor the signature names (or the seller) for a SELL.
> 3. **Tracking** it. This repository ships a tracker for CREATE and BUY.
>
> This repository builds and signs, but never sends, and ships no executor. Settling and recovering are covered by examples
> `10` to `13` and [11](11-independent-execution.md). What has been exercised, and where, is in
> [10](10-limitations-and-open-items.md#deployment-and-what-has-been-exercised).

## The path, as implemented

There is one market, on Robinhood Chain. Base is an entry point.

- **CREATE and BUY.** The user sends one Base transaction to `MoonaBaseIngress` (`create` or `buy`). The ingress computes a
  **commitment** (a hash of the request that injects no `block.chainid`, so both chains compute the same 32 bytes; the request
  itself names the source and destination chains), funds the action through an **Across** deposit, and sends a **LayerZero**
  authorisation message to Robinhood Chain; it emits `Requested`. On Robinhood Chain `MoonaRHReceiver` receives two independent
  legs: the authorisation (`Authenticated`) and the Across fill (`Funded`). When both have landed, an authorised account calls
  `tryCreate` or `tryBuy` ([who may call](#who-may-act-after-initiation)), and the receiver emits `Outcome` (and `Bought` for a
  buy). The curve or pool sees the **receiver** as the buyer.
- **SELL.** The seller **signs** an EIP-712 sell intent on Base against `MoonaIntentAnchor` (a Base contract that holds no state
  and has no functions that change state, so a wallet will sign for chain 8453). **Nothing is sent on Base.** An authorised
  submitter calls `MoonaIntentRouter.executeSell` on Robinhood Chain, which sells on whichever venue is open (curve or pool) and
  bridges the proceeds back to Base over Across. Its first observable moment is on Robinhood Chain:
  `MoonaToken.SellIntentConsumed`, then the venue's event, then `MoonaIntentRouter.SellExecuted`.
- **Account types.** `create` and `buy` on the ingress require `msg.sender == tx.origin` and a key-controlled account (no code,
  or exactly an EIP-7702 delegation designator `0xef0100 || implementation`). Multisigs, ERC-4337 accounts, routers, aggregators
  and any gas-sponsored or relayed flow (where `tx.origin` is the sponsor) are refused. The sell signature is checked as plain
  ECDSA (it never calls ERC-1271), so a contract wallet's signature is never valid either.
- **Base SELL and EIP-7702 delegates.** The contracts accept any valid ECDSA signature from the seller, including a
  7702-delegated account's own key. MOONA's own components apply an extra rule, the ingress deployment's
  `approvedSellDelegates` list: an account with no code is eligible; code that is exactly `0xef0100 || delegate` is eligible only
  if `delegate` is listed; anything else is refused. The list is empty in the protocol's configuration. The reason is Across
  payout safety: the Base SpokePool accepts a depositor's update signature through ERC-1271 when the depositor has code, so a
  permissive delegate could let a stranger redirect the payout, and a delegate that cannot receive ETH makes every fill revert.
  The rule is not in a contract and does not apply to BUY or CREATE. An executor you run is not bound by it, and then carries that
  payout risk itself.

## Who may act after initiation

| Step | Who can do it | Permissionless? |
| --- | --- | --- |
| Across fill to the receiver | any relayer | yes |
| LayerZero verification and delivery | the DVNs and LayerZero's executor; if they do not deliver, anyone can commit and deliver the verified packet | yes |
| `MoonaRHReceiver.tryCreate` | anyone | **yes** |
| `MoonaRHReceiver.tryBuy` | the executor named in the request, or the buyer | no (`WrongExecutor`) |
| `MoonaIntentRouter.executeSell` | the executor in bits 96 to 255 of the signed nonce, or the seller | no (`WrongExecutor`) |
| `MoonaRHReceiver.tryRefund` (after `expiry`, or after a cancel) | anyone; pays WETH to `refundTo` | yes |
| `MoonaBaseIngress.cancel` | the creator, on Base | no |
| `MoonaRefundEscrow.release`, `collectDeferredRefund` (Base) | anyone | yes |
| `MoonaRHReceiver.claimUnusedBudget`, `fundBudget` | anyone (a claim pays `refundTo`) | yes |
| Cancel a signed sell early | the seller, with a Robinhood Chain transaction (`MoonaToken.invalidateSellIntentNonces`) | no |

The named executor is part of the request (BUY and CREATE: `Payment.executor`, inside the commitment) or of the signed nonce
(SELL). The contracts keep no executor allowlist and store no executor address: each request carries its own, and a copy naming
a different executor is a different request. How to choose and bind one, the costs, and the reward (zero) are in
[11](11-independent-execution.md).

## Initiating from Base

Everything below is read from the contracts (`MoonaBaseIngress`, `MoonaAcrossV3Adapter`, `MoonaLayerZeroAdapter`,
`MoonaRefundEscrow`, `MoonaRHReceiver`, `MoonaIntentRouter`, `MoonaSellIntent`) and their ABIs in [`abis/`](../abis/). The examples
[`07`](../examples/07-base-create.ts), [`08`](../examples/08-base-buy.ts) and [`09`](../examples/09-base-sell-sign.ts) implement it, take every
input from a public chain read, the public Across `suggested-fees` API or an explicit argument, refuse (with the contract rule named)
what the contracts would revert on, and send nothing. The executor is always an explicit argument: MOONA's executor address is not
published (it is not in the registry). MOONA's own windows and margins (a 600 s fill window, a 3,600 s expiry margin after
it, a 10 % relay-fee margin, a 30 s plan age) are frontend policy, used by the examples only as labelled defaults.

### Base CREATE and BUY

One Base transaction, payable:

- `create(LaunchRequest launch, Payment payment, bytes quote, bytes options)`: `launch.anchorMetadata` must be true.
- `buy(address token, uint256 minOut, Payment payment, bytes quote, bytes options)`. There is no recipient parameter: the tokens
  and any clamp refund go to `msg.sender` on Robinhood Chain, so the Base account must control the same address there. `minOut`
  is inside the commitment and binds whichever venue executes. `token` is any address at initiation; the receiver refuses one that
  is not a launch of the version's factory, after the buyer has paid, so check it first.

`Payment` fields and the rules the ingress enforces (it reverts `InvalidRequest` otherwise):

| Field | Rule | Where the value comes from |
| --- | --- | --- |
| `principal` | `> 0`. A CREATE's must equal the creation fee plus the exact Creator Buy cost (the creation fee exactly when `allocationBps` is 0); the factory refuses any other amount at execution. | the caller; the factory's creation fee and the curve's allocation quote are public reads |
| `fundingInput` | `>= principal`; the Across deposit takes exactly this much in and delivers exactly `principal` | Across's `suggested-fees` quote (see "The Across API" below) |
| `messagingFee` | must equal the LayerZero endpoint's quote for the exact authorisation message, to the wei | the endpoint's public `quote` call |
| `executionBudget`, `executionReward` | `executionReward <= executionBudget == deliveryValue` | the ingress's public `deliveryValue()` |
| `maximumTotal` | `msg.value <= maximumTotal`; `msg.value` must equal `fundingInput + messagingFee` | the caller |
| `expiry`, `fillDeadline` | `expiry > now`, `fillDeadline > now`, `fillDeadline <= expiry` | the caller, within those bounds (MOONA's app uses a window of at most 600 s to the fill deadline and an expiry 3,600 s after it, which is policy, not a contract rule) |
| `executor` | non-zero; no allowlist | the caller's choice: see [11](11-independent-execution.md#who-executes-what-and-how-a-request-binds-its-executor) |
| `quote` | `abi.encode(uint32 timestamp, uint32 deadline)`; `deadline` must equal `fillDeadline` and not exceed `expiry` | the caller; `timestamp` is passed to Across as its quote timestamp |
| `options` | byte-identical to the ingress's `enforcedOptions()` | the ingress's public getter |

Things that are easy to get wrong:

- The commitment and the Across message are **built on chain** by the ingress from the request, so the transaction itself needs
  no codec. A **quote** does: the LayerZero fee is quoted for the exact authorisation message, and Across's fee must be quoted
  with the request's own message as the deposit message. Both need the request encoded off chain, which is the commitment codec
  vendored in [`vendor/core/codec.ts`](../vendor/core/codec.ts) (version 2; tested offline against the protocol's golden vectors) and used by
  examples 07 and 08. On mainnet (2026-11-29/30) a CREATE and a BUY priced this way by examples 07 and 08 were each filled within
  seconds; that is two observations, not a guarantee of Across's pricing. An under-quoted deposit stays unfilled until refunded.
- The nonce that enters the commitment is `ingress.nonces(sender)`, incremented inside the call. Read it immediately before
  sending, and do not keep two requests from one account in flight while quoting: each changes the other's commitment.
- `Payment` carries no nonce. Sending the same calldata twice creates two requests; for a BUY that is two purchases.
- A request the destination later refuses (a name or symbol over the byte limits, a non-canonical metadata URI, a wrong
  creation fee, a launch over the allocation cap, a closed factory, a token that is not a launch) is not executed. It waits for
  `expiry` and is then refunded **as WETH on Robinhood Chain**, so validate before sending. The ingress rejects a confirmation
  that lands after `fillDeadline`, so quotes go stale in minutes.
- A CREATE's metadata must be a canonical `ipfs://` CIDv1 URI with a keccak hash anchored on chain (see [03](03-token-data.md)).
  MOONA's app pins the document and image through its own gated upload endpoint, which is not a public interface: an integrator
  pins its own content, following the canonical document schema and hash rule in `vendor/core/metadata.ts`.

### The Across API

Examples 07 and 08 price the Across deposit with `GET <api>/suggested-fees` (default `https://app.across.to/api`, override with
`--across-api`), sending the request's own message so the quote covers the receiver's execution. Read on 2026-11-29: that endpoint
answered this route without a key; Across documents it as a legacy API, deprecated in favour of `https://api.across.to/v1`
(which refuses calls without a key), with no published end date. Set `ACROSS_API_KEY` to send your own key as a bearer token.
If Across retires the legacy endpoint, the quote step must move to its current API; the on-chain path does not change.

### Base SELL

[`examples/09-base-sell-sign.ts`](../examples/09-base-sell-sign.ts) builds the typed data below for a wallet's `signTypedData`, finds the nonce by
a public scan of `sellIntentNonceUsed`, checks the registry's anchor and router against the chain, and can sign with a throwaway test key
for local testing. It never submits.

The signed typed data, from `MoonaSellIntent`:

- **Domain:** name `MoonaIntentAnchor`, version `1`, chain id `8453`, verifying contract the Base `MoonaIntentAnchor`
  (registry `intentAnchor`). The anchor's `hashSellIntent` returns the digest for checking.
- **Type:** `SellIntent(address seller,address token,uint256 tokensIn,uint256 minQuoteOutCurve,uint256 minQuoteOutPool,uint256 maxBridgeFee,uint256 marketChainId,uint256 payoutChainId,address router,uint256 nonce,uint256 deadline)`.
- **Values:** `marketChainId` 4663 and `payoutChainId` 8453; `router` the version's `intentRouter`; the floors from the venue's
  public quote (`previewSell`, or the V4 Quoter); `maxBridgeFee` a ceiling on the Across fee, with `bridgeFloor()` bounding the
  smallest acceptable payout (`minOut - bridgeFee >= bridgeFloor`); `deadline` the signature's life, inclusive.
- **Nonce:** `uint256(uint160(executor)) << 96 | n`, with `n` an unused value (`MoonaToken.sellIntentNonceUsed(seller, nonce)`
  tells). With zero upper bits no executor is bound and only the seller can submit.

The seller's tokens are on **Robinhood Chain**, at the same address as the Base account; MOONA has no token on Base. No approval
is needed: the token moves only against the signature. Settlement is `executeSell(intent, signature, curve, bridgeFee)` on
Robinhood Chain, by the named executor or the seller: preconditions, costs and what to do when it stalls are in
[11](11-independent-execution.md#sell-signing-and-settlement).

### Robinhood Chain needs none of this

On Robinhood Chain itself, CREATE, BUY and SELL are direct permissionless calls ([06](06-building-transactions.md)); no executor
is involved. Only the Base entry point needs an executor.

## Identifiers

| Action | Id | Where it appears |
| --- | --- | --- |
| CREATE, BUY | **commitment** | `Requested` (Base), `Recovered` as `identity` (Base escrow), every receiver event (Robinhood Chain) |
| SELL | **intent digest** | `SellIntentConsumed`, `SellExecuted` (Robinhood Chain only) |
| Across deposit | `fundingTicket` | emitted on Base only |

## Events that track a CREATE or BUY

| Event | Chain | Names the person? | Meaning |
| --- | --- | --- | --- |
| `MoonaBaseIngress.Requested(commitment, creator, fundingTicket, request, ticket, refundEscrow)` | Base | yes (`creator`) | Opens the request. `request` and `ticket` are ABI-encoded; `refundEscrow` is the per-request escrow. |
| `MoonaBaseIngress.CancellationSent` | Base | no | The requester asked Robinhood Chain to cancel. Robinhood Chain decides; an executed buy stays executed. |
| `MoonaRefundEscrow.Recovered(identity, beneficiary, amount)` | Base | yes | The escrow swept to the requester. Repeatable; not proof of repayment on its own. |
| `MoonaRHReceiver.Authenticated(commitment, kind, evidence)` | 4663 | no | A LayerZero packet was accepted. Only kind 1 (authorise) authenticates; a cancel (kind 2) also emits it. Fires on duplicates. |
| `MoonaRHReceiver.Funded(commitment, received, principal, refundable)` | 4663 | no | An Across fill arrived. `principal` is what was credited; late or duplicate fills credit 0 and are refundable. |
| `MoonaRHReceiver.Outcome(commitment, terminal, curve, token)` | 4663 | no | The ending: terminal 1 created, 2 cancelled, 3 refunded, 4 bought (0 is open, not an ending). |
| `MoonaRHReceiver.Bought(commitment, buyer, token, spent, tokensOut, refunded)` | 4663 | yes (`buyer`) | A buy executed; `buyer` is the person. |
| `MoonaRHReceiver.Refunded(commitment, beneficiary, amount)` | 4663 | yes | Value returned on Robinhood Chain: a clamp refund inside a success, or a refund of a request that did not execute. |
| `MoonaRHReceiver.BudgetFunded(commitment, amount)` | 4663 | no | A top-up of the execution budget; the funder is not logged. |

Hazards:

- `funded` and `authenticated` are **not ordered**. Either leg can arrive first.
- `Outcome` can be **re-emitted**. A cancel arriving after completion re-emits it with `curve` and `token` zeroed. Never
  overwrite a known market from an `Outcome`.
- **Silent value moves.** `claimUnusedBudget`, `claimExecutionCredit` and the escrow's `collectDeferredRefund` move value and
  emit nothing. A failed `Refunded` push leaves no log for the eventual payout. These are permanent blind spots; do not
  promise to show what the chain does not log.
- An unexecuted sell intent that passes its deadline emits nothing, so "expired" is not observable for a sell.
- **Example 06 does not scale with history.** It scans from each deployment's first block to the settled head, every time,
  and on Robinhood Chain it makes one `eth_getLogs` per receiver event (six) per 10,000-block window. At about 10 blocks per
  second that is about 520 requests per day of history, on top of the Base side, and it grows every day. It is a reference
  for the status rules, not a way to track requests at scale. A tracker that runs continuously keeps its own cursor and asks
  once per window for all six events: each has `commitment` as its first indexed field, so one query with the six `topic0`
  values and the commitment (or no commitment, to follow every request) covers them.
- **Selling has no tracker here.** [`examples/06`](../examples/06-track-cross-chain.ts) follows CREATE and BUY by commitment. A
  Base SELL has no Base transaction and no commitment: follow it by its intent digest through `SellIntentConsumed` and
  `SellExecuted` on Robinhood Chain, and the Across fill on Base. There is no status machine for it in this repository.

## Status of a request

The status is a **function of everything recorded**, never of the last event, so every order of arrival that sees the same
events reaches the same answer. The rule is the protocol's `requestStatus`, vendored unchanged in
[`vendor/core/settlement.ts`](../vendor/core/settlement.ts); `reportRequest` in the example feeds it.

`requested`, `funded`, `authenticated`, `ready` (both legs), `executed`, `cancelled`, `refunded`, `expired`.

- `executed` once the receiver ended it as created or bought. A later refund of something else (a clamp excess, a duplicate
  fill, a dust sweep) does not undo it.
- **Refunds are judged per leg.** The origin leg owes the Across deposit's `inputAmount` (from `Requested.ticket`) unless the
  ticket reached Robinhood Chain; the market leg owes everything the receiver received. `refunded` only when both are whole.
- The ticket counts as having reached Robinhood Chain only when one fill delivered at least the request's `principal`, because
  anyone can fill a relay carrying the request's public message; a dust fill must not repay the ticket.
- An escrow sweep below `fundingInput` repays nothing.
- A confirmed cancel is `cancelled` until its refund is whole, then `refunded`. A refund ending that still owes value is `expired`.

## Recovery

Every refund and re-delivery path (Across never fills, LayerZero does not deliver, the named executor is down, every SELL failure) is in
[11](11-independent-execution.md#recovery-by-failure-point). Neither refund leg depends on MOONA's executor. A request's status is judged
per leg, as above.

## Avoiding double counting

1. A Base request is **not** a trade. The execution on Robinhood Chain is the one trade; `Requested` annotates it.
2. Pre-graduation, the curve's `Bought.buyer` is the receiver and `recipient` is the user; the receiver's `Bought` follows in
   the same transaction at a higher log index. Post-graduation there is no curve event: the pool's `Swap.sender` is the
   receiver, and `MoonaRHReceiver.Bought` is the only MOONA log that names the buyer.
3. For a sell, the curve's `Sold.seller` is the router. The person is `SellExecuted.seller` (and `SellIntentConsumed.seller`).
   `SellExecuted` is the better anchor: it alone reports the venue, the proceeds and the bridge fee together.
4. Never store one row spanning the two chains; each leg rolls back on its own reorg.
5. The same cross-chain commitment must not be counted for volume twice: count the market-chain trade only.

`examples/04-index-trades.ts` implements points 2 and 3: a trade whose executor is a registered receiver or router has no
trader until the naming event in the same transaction supplies one, and it then carries the request id.

## Reading `Requested`

`request` is `abi.encode` of the request struct, and `ticket` of the Across ticket. Take their types from the compiled ABIs,
not from a hand copy: the request's type is the first input of `MoonaBaseIngress.cancel`, the ticket's is the output of the
funding adapter's `deposit`. The funding adapter's ABI is not in the protocol's public ABI set, so
[`vendor/core/MoonaAcrossV3Adapter.ts`](../vendor/core/MoonaAcrossV3Adapter.ts) carries it. Accept only a request that
re-encodes to exactly its bytes: an older or malformed payload decodes with shifted fields into plausible numbers.
