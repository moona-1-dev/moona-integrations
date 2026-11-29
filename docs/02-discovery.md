# 02 Discovery

How to find every MOONA token, once, across factory versions and reorgs. Runnable form:
[`examples/01-discover-launches.ts`](../examples/01-discover-launches.ts).

## The discovery event

`MoonaFactory.Launched` is emitted once per launch by the factory of the version that created it. It is the canonical
identity: `curve`, `token` and `creator` are indexed; `versionConfig`, `creatorVault` and the Creator Buy figures follow
(full signature: [`abis/events.json`](../abis/events.json)).

| Field | Meaning |
| --- | --- |
| `curve` | The launch's primary key. `MoonaFactory.launchOf(curve)` returns the launch record, and the graduator and fee escrow resolve everything from it. |
| `token` | The ERC-20 an app shows. One token per curve. |
| `creator` | The launching account. For a launch started from Base, the Base account. |
| `versionConfig` | The version's address graph. |
| `creatorVault` | The Creator Buy's vesting contract; the zero address when the launch has no Creator Buy. |
| `creatorTaxBps` | The launch's creator tax, immutable for this launch. |
| `creatorAllocation*`, `vestingStart/End` | The Creator Buy: share of supply in bps, tokens, gross and net ETH cost, linear unlock window. |

Follow-up events in the same transaction:

- `MoonaFactory.MetadataAnchored(curve, token, metadataURI, metadataHash)` follows `Launched` for launches made with a
  metadata URI (and for Base-originated creates). A launch made with `launchAndAllocate` has no URI. See [03](03-token-data.md).
- `MoonaCurve.CreatorAllocated` and `MoonaCurve.PublicTradingOpened` come from the curve in the same transaction.
- **The Creator Buy emits no `Bought`.** It runs inside the launch. `Launched` and `CreatorAllocated` are its only record.

## Versions

- Watch the factory of **every** registry version (`registry/4663.json` `deployment.versions[]`), each from its
  `deploymentBlock`. A new version is added beside the old ones; the old ones keep trading and keep emitting.
- A launch's version is the registry entry whose `factory` emitted its `Launched` log. Read the launch's economics from that
  factory (`previewLaunchEconomics()`), never from the newest version. A launch keeps the terms it launched under.
- Version `status` (`active`, `closed`, `superseded`) says whether the factory takes **new** launches. It says nothing about
  trading: every status keeps trading. `NewLaunchesPermanentlyClosed` marks a factory that will never launch again.
- Compare the runtime code hash of each registered contract with `runtimeCodeHashes` before trusting it.

## Identity and deduplication

Use these keys, and nothing weaker:

| Thing | Key |
| --- | --- |
| A launch | the curve address (the token address is indexed too, but the curve is the protocol's own key) |
| A log | `${chainId}-${txHash}-${logIndex}` |
| A trade | the log key of its `Bought`, `Sold` or pool `Swap` |
| A cross-chain request | the commitment (create, buy) or the sell-intent digest (sell) |

A transaction hash alone is not an identity once two chains share a store, and `(txHash, logIndex)` is not either: this is
why the log key starts with the chain id. Overlapping range reads, retried pages and reorg re-reads all deliver duplicates;
the examples dedupe on the log key, and the discovery example also keeps one record per curve.

`getLogs` over a long history must be paged to the registry's `getLogsMaxRange` (10,000 blocks for both chains in the
protocol's own configuration). `examples/_shared/logs.ts` does this. The official Robinhood Chain endpoint enforces a limit on
**results** instead (10,000 matched logs per query, `logs matched by query exceeds limit of 10000`), so a range over a busy
address can fail well under 10,000 blocks: halve it and retry. See [10](10-limitations-and-open-items.md#public-rpc-prerequisites).

## Finality and reorgs

What the registry records, and what MOONA's reference indexer does, are different, and both are stated here.

- Robinhood Chain: registry `finality.reorgDepthBlocks` is **200** blocks (about 20 s at 100 ms blocks). Base: **64** blocks
  (the registry's `blockTimeMs` of 2000, copied from the protocol's chain configuration, would make that about 128 s; block headers read on 2026-11-27 showed about 0.2 s per
  Base block, which would make it about 13 s: measure it before relying on either). Depths are in each chain's own blocks and
  are not interchangeable.
- `hasSafeFinalizedTags` is `null` for Robinhood Chain, meaning unverified. The official endpoint served both tags when probed
  on 2026-11-27, about 10 to 20 minutes behind head ([10](10-limitations-and-open-items.md#public-rpc-prerequisites)). That is an
  observation, not a guarantee. Use the `finalized` tag for anything that credits value if your provider serves it.
- MOONA's reference indexer runs on a framework whose reorg window is 30 to 60 blocks, **not** the registry's 200; the
  difference is an accepted risk of that indexer (see [10](10-limitations-and-open-items.md#finality)). If you need to be
  safer than they are, wait the registry depth before treating a row as settled. The examples read up to `head - reorgDepthBlocks`.
- Roll back per chain: the two chains reorg on different schedules. Never store one row that spans both. A cross-chain
  request is two legs on two chains joined by an id, each rolled back on its own.
- Never cache chain state without the block it was read at.

## Reading the examples

`discoverLaunches` in the example: for each version, page `Launched` and `MetadataAnchored` from the factory between
`deploymentBlock` (or `--from-block`) and the settled head, decode with the factory ABI, join metadata by curve, and
return one record per curve. With an empty registry it stops with `registry not populated for chain 4663`.
