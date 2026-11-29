# 08 Events

Every event of every ABI in this repository, with its exact signature and `topic0`, is in
[`abis/events.json`](../abis/events.json) (generated from the ABIs; a field list per event, with `indexed` marked). This page
adds what the signature cannot say: what each event is for, how to key it, and which ones to leave out. Signatures are not
repeated here so there is one place to keep right.

**Addresses.** Which registry field or event gives each contract's address is in [`abis/index.json`](../abis/index.json).

**Keys.** Log key `${chainId}-${txHash}-${logIndex}`. A launch is its curve. A cross-chain request is its commitment (create,
buy) or intent digest (sell). Pool events are keyed by pool id. Burns are `Transfer(from != 0, to == 0)`; there is no `Burned`
event.

## Discovery and launch (Robinhood Chain)

| Contract | Event | Use |
| --- | --- | --- |
| `MoonaFactory` | `Launched` | **The discovery event.** One per launch. |
| `MoonaFactory` | `MetadataAnchored` | URI and keccak-256 of the metadata document; follows `Launched`. |
| `MoonaFactory` | `CreationFeeAccrued`, `WindowTaxAccrued`, `BaseFeesAccrued`, `FeesClaimed` | Pre-graduation fee accounting. Creation fee and window tax are 100 % protocol; `BaseFeesAccrued` splits the curve base fee between creator and protocol. |
| `MoonaFactory` | `ReserveSynced`, `CurveRetired`, `NewLaunchesPermanentlyClosed` | Reserve accounting and a factory that will never launch again. `ReserveSynced.previous` is the curve's `trackedQuote` before a trade. For operators of an indexer; not needed to trade. |
| `MoonaVersionConfig` | `VersionFinalized` | A version's address graph became final. |
| `MoonaCreatorVault` | `VaultInitialized`, `AllocationVested` | The Creator Buy's terms, and each release to the creator. |

## Curve phase

| Contract | Event | Use |
| --- | --- | --- |
| `MoonaCurve` | `Bought`, `Sold` | The public trades. See [04](04-trades-and-graduation.md#curve-trades). |
| `MoonaCurve` | `CreatorAllocated` | The Creator Buy, inside the launch transaction. It emits no `Bought`. |
| `MoonaCurve` | `PublicTradingOpened` | Once, at the end of the launch transaction. |
| `MoonaCurve` | `FeesCollected` | The permissionless fee flush: base fee and creator tax. The only report that the creator tax was paid. |
| `MoonaCurve` | `ClaimCredited`, `Claimed` | A payout whose 30,000-gas push failed is credited and later claimed. |
| `MoonaCurve` | `SellAuthorizationUsed`, `SellNoncesInvalidated` | A delegated curve sale: who submitted it; a seller's nonce cancellation. |
| `MoonaCurve` | `Graduated` | The curve's own graduation record: quote and tokens seeded. The pool facts are in the graduator's event. |
| `MoonaCurve` | `EIP712DomainChanged` | Standard EIP-5267 notice; not a market event. |
| `MoonaToken` | `Transfer`, `Approval` | ERC-20. Burns are transfers to the zero address. |
| `MoonaToken` | `SellIntentConsumed`, `SellIntentNoncesInvalidated` | A Base-signed sale's nonce was burned (names the seller and the intent digest); a seller's nonce cancellation. |

## Graduation and pool phase

| Contract | Event | Use |
| --- | --- | --- |
| `MoonaGraduator` | `Graduated` | **The post-graduation discovery event**: pool id, opening price, seed, tokens burned, liquidity. |
| `MoonaLocker` | `PositionMinted` | The locked graduation position. |
| `MoonaHook` | `PoolGuardOpened`, `GuardShareBurned` | The guard window starts; tokens burned from a guarded buy (the buyer receives `rawOutput - burned`). |
| `MoonaHook` | `PoolFeeRatesRecorded` | The launch's rates, read once and charged for the pool's life. |
| `MoonaHook` | `TradeFeeCharged` | The ETH fee of one swap; follows its `Swap`, precedes any `GuardShareBurned`. Emitted even at fee 0. |
| `MoonaHook` | `FeesFlushed` | The hook moved a pool's pending ETH fee to the escrow. |
| PoolManager (Uniswap) | `Swap` | Not in this ABI set: it is Uniswap's event. Its ABI is in `vendor/core/v4-swap.ts`; filter by `id`. |

## Fee collection and claims

| Contract | Event | Use |
| --- | --- | --- |
| `MoonaLocker` | `FeesCollected` | Donations realised from the locked position, by pool-key slot. |
| `MoonaCollector` | `FeesCollected` | **Same name, different event, same transaction** as the locker's. Carries who invoked it and the hook's flushed ETH fee. `realised` is a packed v4 balance delta. Indexing both into one row double counts. |
| `MoonaFeeEscrow` | `FeesSettled` | A settlement split by role. An all-zero one is a no-op. `tokenBurned` is non-zero only for donations. |
| `MoonaFeeEscrow` | `HookFeesSettled` | The settlement of the hook's trading fee, just credited by the `FeesSettled` before it. |
| `MoonaFeeEscrow` | `Claimed`, `CreatorRecipientChanged` | Pull claims per recipient and currency; a creator payout address change. |

## Cross-chain

See [07](07-cross-chain.md) for meaning and hazards.

| Contract | Event | Chain | Use |
| --- | --- | --- | --- |
| `MoonaBaseIngress` | `Requested`, `CancellationSent` | Base | Opens a request; a cancellation was requested. |
| `MoonaBaseIngress` | `PacketAuthenticated` | Base | Present in the ABI by inheritance; unreachable on Base. |
| `MoonaRefundEscrow` | `Recovered` | Base | Origin leg refund; `identity` is the commitment. |
| `MoonaRHReceiver` | `Authenticated`, `Funded`, `BudgetFunded` | 4663 | The two independent legs and budget top-ups. |
| `MoonaRHReceiver` | `Outcome`, `Bought`, `Refunded` | 4663 | The ending, the person behind a buy, value returned. |
| `MoonaIntentRouter` | `SellExecuted` | 4663 | A Base-signed sale completed; names the seller, venue, proceeds and bridge fee. |

`MoonaIntentAnchor` declares no events and has no state-changing function.

## Not in these ABIs

Uniswap's PoolManager, Universal Router, Quoter and Permit2, and Across's SpokePool, are third parties' contracts with their
own ABIs. This repository carries only the fragments its examples use (`examples/_shared/v4-external.ts`) and the
PoolManager `Swap` event. The funding adapter's ABI is vendored only for the layout of `Requested.ticket`.

There is deliberately no event for a tax exemption: no mechanism exists to emit one.
