# 11 Independent execution and recovery of Base-originated actions

How an integrator creates, buys and sells from Base **without relying on MOONA's executor**, who must pay for what, and what to do
at every point where a request can stall. [07](07-cross-chain.md) says what the contracts allow and who may act; this page is the
procedure.

Runnable forms. Each is one read-decide-simulate pass: it reads state, decides what the given caller is permitted to do, builds the
calldata and simulates it with `eth_call`. None loops, scans, stores anything or sends a transaction. The decision logic is in
[`examples/_shared/execution-rules.ts`](../examples/_shared/execution-rules.ts) and is unit-tested offline.

| Example | Simulates | Chain |
| --- | --- | --- |
| [`10-settle-request.ts`](../examples/10-settle-request.ts) | `MoonaRHReceiver.tryCreate`, `tryBuy`, `tryRefund` or `claimUnusedBudget`: the first one this caller is permitted | Robinhood Chain |
| [`11-execute-sell.ts`](../examples/11-execute-sell.ts) | `MoonaIntentRouter.executeSell`, after mirroring every check made before custody; prints the seller's cancellation call | Robinhood Chain |
| [`12-recover-origin-leg.ts`](../examples/12-recover-origin-leg.ts) | `MoonaRefundEscrow.release` and `collectDeferredRefund` | Base |
| [`13-redeliver-authorization.ts`](../examples/13-redeliver-authorization.ts) | `EndpointV2.lzReceive` for the request's authorization packet | Robinhood Chain |

All four stop with `RegistryNotPopulatedError` while the registry is empty. They do not replace [`06`](../examples/06-track-cross-chain.ts)
(tracking) or the builders `07` to `09` (initiating). This repository ships **no executor**: the examples decide and simulate for one
caller and leave sending to that caller.

Labels, as elsewhere: **VERIFIED** = read in the protocol's source at the commit in
[`provenance/manifest.json`](../provenance/manifest.json); **INFERRED** = follows from verified source but was not read or run;
**UNVERIFIED** = needs a source this repository does not have (LayerZero or Across code, a live network); **UNMEASURED** = no
measurement exists at the recorded commit. Nothing here has been run on a live MOONA deployment.

## Who executes what, and how a request binds its executor

The table of who may call each step is in [07](07-cross-chain.md#who-may-act-after-initiation). What an integrator chooses:

| Action | Entry point on Robinhood Chain | Who may call | Where the executor is bound |
| --- | --- | --- | --- |
| CREATE | `MoonaRHReceiver.tryCreate(commitment)` | anyone | `payment.executor` is required non-zero and sits inside the commitment, but is **not enforced** |
| BUY | `MoonaRHReceiver.tryBuy(commitment)` | the bound executor or the buyer | `payment.executor`, inside the commitment |
| SELL | `MoonaIntentRouter.executeSell(intent, signature, curve, bridgeFee)` | the bound executor or the seller | bits 96 to 255 of the signed `nonce` |

All three VERIFIED (`MoonaRHReceiver.tryCreate`, `tryBuy`; `MoonaIntentRouter._preflight`; `MoonaBaseIngress.create`, `buy`).

**BUY.** Pass the executor's address as `--executor` to [`08-base-buy.ts`](../examples/08-base-buy.ts). It goes into the request as
`Request.executor` and so into the commitment: a copy of the request that names another executor is a different request, and nobody can
squat on yours. There is no allowlist and no stored executor, so an integrator's executor key rotates by naming a new address in
new requests. The buyer may always execute their own BUY.

**SELL.** Build the nonce as [07](07-cross-chain.md#base-sell) describes (`sellNonce` in [`09-base-sell-sign.ts`](../examples/09-base-sell-sign.ts)). The
router reads the executor from bits 96 to 255 and the signature covers the whole nonce, so a caller who rewrites the nonce to name
itself fails `BadSignature`. Upper bits zero bind nobody: only the seller can submit. The binding is signed bytes, not contract state,
so there is nothing to register and an executor's key rotates by naming a new address in new intents. VERIFIED.

**CREATE.** The executor field is carried because the ingress refuses zero, and is not read by `tryCreate`: a new curve is deployed
inside the call, so there is nothing to front-run. Anyone, including you, can call it. VERIFIED.

**Choosing.** Three options, none of them a promise by MOONA:

1. **The user settles it:** the buyer or seller submits from their own key. Needs Robinhood Chain gas, which a Base-only user normally lacks.
2. **The integrator runs an executor** and names its address. It pays Robinhood Chain gas, chooses the moment, and for a SELL chooses
   `bridgeFee` within the signed cap. A named BUY executor can pick a moment at which the price has moved against the buyer down to
   `minOut`, and a BUY's terms are public on Base before it can run, so a tight `minOut` is the buyer's protection and an executor
   needs its own guard.
3. **MOONA's executor is named.** Not recommended: see [Executor availability](#executor-availability-and-its-limits).

## SELL: signing and settlement

Signing is described in [07](07-cross-chain.md#base-sell): one EIP-712 signature, scoped to Base, nothing sent. The signature goes to
whoever will execute it; the contracts do not care how it gets there. For an executor you run, that is your own client delivering it
to your own service. MOONA's private backend takes signatures for MOONA's executor only.

**Who may call** `executeSell(intent, signature, curve, bridgeFee)` on Robinhood Chain: the executor bound in the nonce, or the seller.
Anyone else is refused with `WrongExecutor` before anything moves.

**Preconditions**, in the router's own order (`MoonaIntentRouter._preflight`), every one VERIFIED. All run before the seller's tokens
move, so a refused call moves nothing and burns no nonce:

| # | Check | Error |
| --- | --- | --- |
| 1 | caller is the nonce's executor or the seller | `WrongExecutor` |
| 2 | `intent.router` is this router; `marketChainId` is the chain it runs on; `payoutChainId` is the router's | `WrongRouter`, `WrongMarketChain`, `WrongPayoutChain` |
| 3 | `block.timestamp <= deadline` (inclusive) | `Expired` |
| 4 | `curve` is the factory's record for `intent.token` | `UnknownLaunch` |
| 5 | the signature recovers `intent.seller` as plain ECDSA under the Base-scoped domain (ERC-1271 is never consulted) | `BadSignature` |
| 6 | `bridgeFee <= intent.maxBridgeFee` | `BridgeFeeTooHigh` |
| 7 | the binding floor (the pool's after graduation, the curve's before) minus `bridgeFee` is at least `bridgeFloor()` | `BelowBridgeMinimum` |

Then the token's own checks (`MoonaToken.transferWithSellAuthorization`): the router is the token's router, the intent names the
token itself, the deadline, `tokensIn != 0`, the nonce unused (`IntentUsed`), the signature again, and the seller's balance. Refusals
that depend on the market at execution (`SlippageExceeded` against the signed floor, `ProceedsMismatch`, `PartialFill`, `NoPool`,
`TokensRetained`) cannot be mirrored offline: that is why example 11 also simulates. The seller's tokens move only inside a successful call.

`bridgeFee` is the executor's one economic input: wei withheld from the proceeds as the Across relayer's fee, never above the signed
cap. Proceeds, less the fee, go to the seller on Base; `depositor` and `recipient` are both the seller and neither is a parameter.

## Recovery by failure point

Everything below is permissionless unless stated, and every step is paid in the sender's gas on the chain it runs on.

### Across never fills a CREATE or BUY

Base side, [`12-recover-origin-leg.ts`](../examples/12-recover-origin-leg.ts). The request's deposit was made by a per-request
`MoonaRefundEscrow`. VERIFIED:

1. Wait until `block.timestamp > fillDeadline` (strictly: at the deadline a fill can still land, so a release and a fill can never both happen).
2. `collectDeferredRefund()`: anyone; asks the Across pool to pay the escrow's deferred refund into the escrow. It reverts when Across
   has credited nothing yet. Across refunds an unfilled deposit in a later bundle, hours after the deadline.
3. `release()`: anyone; pays the escrow's whole balance to the requester, the escrow's fixed beneficiary. Repeatable; a no-op while empty.

How Across itself schedules and settles that refund is Across's behaviour: UNVERIFIED here beyond the escrow's own rules.
Robinhood Chain side: if the authorization arrived but nothing was funded, `tryRefund` has nothing to pay; after `expiry`
`claimUnusedBudget` returns any execution budget.

### LayerZero does not deliver the authorization

The authorization is normally delivered by LayerZero's own executor. If it is not:

- **Re-deliver it,** [`13-redeliver-authorization.ts`](../examples/13-redeliver-authorization.ts): call `EndpointV2.lzReceive(origin,
  receiver, guid, message, extraData)` on Robinhood Chain with the packet from the ingress's `PacketSent` log (found in the Base
  transaction that made the request). `receiver` is the Robinhood Chain authorization adapter (registry `rhAuth`). The adapter accepts
  only the endpoint as its caller, and checks the origin, the peer, its configuration and that the guid was not delivered. VERIFIED
  for those adapter guards. That **any account** may call the endpoint once the packet is verified, and what the endpoint requires
  first, is **INFERRED**: the endpoint is not in the protocol's source. The reference is the protocol's own recovery, which sends exactly this
  call (core `apps/xchain/src/chain/ports.viem.ts`, its `lz-receive` case; allowed by `send-policy.ts`). Its fork tests record
  `LZ_InvalidNonce` when packets of one sender were delivered out of Base's send order, so deliver in send order. Simulate first: the
  example does, and a revert means do not send. A value of zero is enough for a request with a zero reward (INFERRED).
- **Or let it expire.** After `expiry` anyone may call `tryRefund(commitment)`: the principal comes back as **WETH on Robinhood Chain** to
  `refundTo`, and a surplus (duplicate or late funding) with it. The requester needs gas on that chain to move the WETH.
- **Cancelling early** needs the same transport: `MoonaBaseIngress.cancel` (creator only, on Base) sends a LayerZero packet that must also be delivered.

### The named executor is down or absent (BUY)

A BUY bound to an executor that does not act waits for `expiry`. Nobody else can execute it, except the buyer:

1. **Execute it yourself as the buyer:** `tryBuy(commitment)` from the buyer's key ([`10-settle-request.ts`](../examples/10-settle-request.ts)
   with `--caller` the buyer). Needs the authorization and the fill, a block time before `expiry`, and Robinhood Chain gas; tokens and any clamp refund go to the buyer.
2. **After `expiry`, `tryRefund(commitment)`:** anyone may call it; it pays WETH on Robinhood Chain to `refundTo`.
3. **`claimUnusedBudget(commitment)`:** anyone; pays unused execution budget to `refundTo` once the request ended or expired.

A Base-only buyer has no Robinhood Chain gas; nothing in MOONA supplies it. Moving ETH there is the buyer's own action (a public
Across deposit by hand), or a third party calls `tryRefund` for them. A CREATE has no such wait: anyone can call `tryCreate`.

### SELL

Nothing has moved until `executeSell` succeeds, so each failure leaves the seller whole:

- **Seller self-submission.** The seller calls `executeSell` with their own signature from a Robinhood Chain account with gas
  ([`11-execute-sell.ts`](../examples/11-execute-sell.ts), `--caller` the seller). The signature is still checked. Permitted for a bound or an unbound nonce.
- **Let the deadline lapse.** The intent can never execute afterwards, the nonce stays unused and the tokens are untouched. A lapse emits nothing, so it is not observable.
- **Cancel early:** `MoonaToken.invalidateSellIntentNonces(word, mask)` on Robinhood Chain, only for the sender's own nonces: one bit
  cancels one intent (`word = nonce >> 8`, `mask = 1 << (nonce & 0xff)`). Example 11 prints it. It needs Robinhood Chain gas, which is why a short deadline is the real protection.
- **An executor that is down** cannot be replaced for that intent: it is bound by the signed nonce. Let it lapse and sign a new intent naming another executor, or self-submit.
- **The return leg is not filled by Across.** The executor's call succeeded and the proceeds were deposited to Across with the seller as
  both depositor and recipient. If no relayer fills it before the router's `fillWindow()`, Across refunds the depositor, the seller,
  **on Robinhood Chain**, as WETH. The router's source and the protocol's specification state this; that Across does it, and when, is Across's behaviour: UNVERIFIED live.
  A Base-only seller needs Robinhood Chain gas to move it.

Selling on Robinhood Chain directly (`curve.sell`, or the pool) is also always open, with no bridge; see [06](06-building-transactions.md).

## Costs and prerequisites

| Cost | Paid by | How much |
| --- | --- | --- |
| Base gas of `create` or `buy` | the initiator, in one Base transaction | UNMEASURED at the recorded commit |
| LayerZero messaging fee | the initiator, in the same transaction, on top of `fundingInput` | exactly the endpoint's `quote` for the authorization message, to the wei (`msg.value == fundingInput + messagingFee`) |
| Across relay fee | the initiator, **inside** `fundingInput - principal`: the deposit takes `fundingInput` in and delivers exactly `principal` | Across's quote, plus the margin you choose |
| Robinhood Chain gas of `tryCreate`, `tryBuy`, `executeSell`, `tryRefund`, `claimUnusedBudget`, a re-delivery | whoever sends it; nobody reimburses them | see below |
| Base gas of `release`, `collectDeferredRefund`, `cancel` | whoever sends it | UNMEASURED |
| SELL return fee | the seller, withheld from the proceeds | `bridgeFee` chosen by the executor, at most the signed `maxBridgeFee`; the binding floor minus the fee must stay at or above the router's `bridgeFloor()` |
| Execution reward | nobody | **0** |

- **The reward is zero.** The builders set `executionBudget = executionReward = deliveryValue()` (the ingress refuses any other budget),
  which the protocol's V1 options set to zero; its deployment checks refuse any other value (`packages/contracts/script/MoonaXchainSplitSteps.sol`,
  `deliveryValue() == 0`). VERIFIED in the protocol's source. Read `deliveryValue()` on the deployed ingress: a non-zero value would be credited to
  the submitter of the execution (`executionCredits`, paid by `claimExecutionCredit`). With zero, **nothing pays an executor for its gas**.
- **`bridgeFloor()`.** An immutable of the router, set at deployment from Across's live minimum with margin, and not a signed field: a seller is not asked to attest to a bridge's minimum. Read it
  from the router; this repository states no value because none is published. Example 09 refuses a floor below it.
- **Gas figures.** The protocol records `executeSell` at **177,851** gas before graduation and **207,971** after (its venue-flows prototype
  harness, `docs/70-product/24-token-native-sell-authorization.md` section 11; that token carried an extra field and an ERC-1271 branch, so not like-for-like with the final contracts: a guide, not a bound).
  For `tryCreate`, `tryBuy` and the ingress there is **no measurement at the recorded commit** (UNMEASURED). Two records from earlier trees exist and are
  UNVERIFIED as to harness: a first post-graduation Base BUY's `lzReceive` at 383,453 gas funded-first and 645,951 authorization-first against the 1,000,000-gas option, with the swap inside
  `tryBuy` at 494,240 (the source does not say whether that is the swap alone or the whole call); and a `tryCreate` at 4,620,383 on 2026-10-27, before the 2026-11-20 amendment.
  Use `eth_estimateGas`: examples 10 to 13 print the estimate of the call they simulate, from your own node, now.

The Base side also needs a key-controlled account for `create` and `buy` ([07](07-cross-chain.md#the-path-as-implemented)).

## Executor availability and its limits

What is and is not true of MOONA's executor, as implemented at the recorded commit. It is a description, **not a commitment**.

- **Its address is unpublished** and not in the registry. Until MOONA publishes it and states a commitment, do not name it in anything that matters.
- **Only the bound executor or the user can execute a BUY or SELL.** Naming MOONA's executor in a request means no other party can run it, whatever happens to MOONA's service.
- **It settles** every authenticated, funded, unexpired CREATE, and every BUY whose `executor` is its own address, finding them from Base events. It also performs the refund steps of every request.
- **For a SELL it settles only signatures delivered to MOONA's private backend.** There is no public intake: a third party's SELL cannot reach it.
- **No reward:** it pays Robinhood Chain gas from its own balance and earns nothing from the request (reward 0), so no one is paid to run one.
- **Per-hour send limits** (a cap on signed sends and on their worst-case cost per hour) and a minimum balance apply. Under load a request can wait.
- **A request bound to a down executor waits for expiry,** then is refunded as WETH on Robinhood Chain. A SELL bound to it lapses at its deadline.

## When all of MOONA's infrastructure is offline

moona.lol, MOONA's executor, its private backend and its indexer being unreachable stops none of the contract paths above. An integration that
runs on its own needs:

| Needs | For |
| --- | --- |
| Its own RPC for Robinhood Chain and for Base ([10](10-limitations-and-open-items.md#public-rpc-prerequisites)) | every read and simulation; `eth_getLogs` history for tracking |
| A copy of this repository's `registry/` and `abis/` | the addresses, deployment blocks and code hashes, and the call encodings; verify them against the chain with `runtimeCodeHashes` |
| An account with Robinhood Chain gas and the key of the executor it names, or the user's own key and gas | `tryCreate`, `tryBuy`, `executeSell`, refunds |
| LayerZero's endpoint and DVNs | the authorization (its address is read from the ingress); a public re-delivery is the fallback |
| Across: its SpokePool contracts, relayers and, for a fee quote, its HTTP API (a key of your own) | the fill, the return leg and the fee quote |
| IPFS: your own pin of a CREATE's metadata, any gateway to read it | the metadata ([03](03-token-data.md)) |

It does not need: moona.lol, MOONA's app, MOONA's executor or provider, any MOONA API, an allowlist, a MOONA signature or nonce, an upload endpoint, or a
price service. Two things stay outside the integrator's control even then: the Across SpokePool is a proxy that Across governance can upgrade, and the LayerZero
configuration is fixed at deployment in the adapter. The receiver, router, ingress, escrow and adapter sources contain no owner, role or setter (searched for
`onlyOwner`, `Ownable`, `AccessControl` and `onlyRole`: none), so nothing there can be switched off by an administrator. That is a reading of the
source, not a proof.
