# 01 Getting started

## What MOONA is, factually

- **Robinhood Chain (4663)** is the one market chain. It holds every token, bonding curve and Uniswap v4 pool. Block time is
  about 100 ms; the registry records the chain's reorg depth and `eth_getLogs` range (`registry/4663.json`).
- **Base (8453)** is an entry chain, not a market. MOONA deploys access contracts there. A Base user's create, buy or sell
  executes on Robinhood Chain against the same single market. A token has one price, on one chain.
- A **factory version** is an immutable deployment of the protocol. New versions are added beside old ones; an old version
  keeps trading. Everything below is per version.
- Quote asset: **native ETH**. Tokens have 18 decimals and a fixed supply minted once to the curve.

## Prerequisites

- **Your own RPC for each chain.** The endpoints in the registry are run by the chain teams, are rate limited, and are documented
  as not for production. Set `MOONA_RPC_4663` and `MOONA_RPC_8453`. What to ask of the provider:
  - `eth_getLogs` back to each version's `deploymentBlock`, with a result limit you can live with. The official Robinhood Chain
    endpoint limited a query to 10,000 matched logs (not a block range) and served logs at least 30 days back when probed;
    the examples split a range when the endpoint reports the limit ([02](02-discovery.md)).
  - **Archive state** if you read state at an old block (a price or supply as of block N). The official Robinhood Chain
    endpoint served state only about 11 to 13 minutes behind head.
  - Optionally the `safe` and `finalized` block tags. The registry says whether they are verified; they were served when probed.
  - For Base: a provider of your own. The official Base endpoint answered with `429` after a few requests.

  The measurements, their date and their limits are in [10](10-limitations-and-open-items.md#public-rpc-prerequisites).
- Node.js 22 or later and `npm install` to run the examples. The only runtime dependency is `viem`.
- For the Base examples (`07`, `08`): Across's public `suggested-fees` endpoint, optionally with your own key in `ACROSS_API_KEY`
  ([07](07-cross-chain.md#the-across-api)).
- Nothing in this repository calls a MOONA server. Discovery, token data, trade history, metrics, Robinhood Chain trading and
  cross-chain tracking read the chain. **Base-originated creates, buys and sells** are permissionless to initiate at the
  contract level and the examples build them without sending anything, but settling a Base buy or sell needs an executor
  that the integrator runs or the user's own Robinhood Chain gas ([07](07-cross-chain.md), [11](11-independent-execution.md)).

## The registry

`registry/<chainId>.json` is validated by `registry/registry.schema.json`.

- **Market chain (4663):** `deployment.versions[]`, oldest first. Each entry has the factory, version config, graduator,
  hook, locker, fee escrow, collector, creator-vault implementation, the cross-chain receiver and router where the version
  has them, `deploymentBlock`, `status`, creation-fee fields and `runtimeCodeHashes`.
- **Ingress chain (8453):** `deployment.ingressDeployments[]`. Each entry is bound to one market version
  (`marketChainId`, `marketVersionId`) and names the ingress, its funding adapter and the asset it funds in.
- **`external`:** contracts MOONA did not deploy (Uniswap v4 PoolManager, Universal Router, V4 Quoter, StateView, Permit2,
  Multicall3, the Across SpokePool), each with where the protocol repository records it.
- **A chain with no deployment** has `deployment.status` `not-deployed` and an empty list, and the examples stop with
  `registry not populated`. The schema refuses a populated list under that status, so a half-filled file cannot validate.

Rules for using it:

1. Start indexing a version at its `deploymentBlock`.
2. Index **every** version, not the newest. A launch belongs to the version whose factory emitted it.
3. Compare the keccak-256 of a contract's runtime code with `runtimeCodeHashes` before trusting an address.
4. Never type an address in your code; read it from the registry. Per-launch addresses (curve, token, creator vault) come
   from `Launched`; per-request refund escrows from `Requested`.
5. The registry omits custody and operations addresses on purpose. Fee recipients are readable from the contracts.

Third-party addresses (`external`) are the protocol repository's record, not a MOONA attestation. Across's SpokePool is a
proxy that Across governance can upgrade.

## Layout

| Path | Contents | Edited by hand? |
| --- | --- | --- |
| `abis/` | `<Contract>.json`, `<Contract>.ts` (typed copy), `index.json`, `events.json` | no, generated |
| `registry/` | per-chain registry and `registry.schema.json` | schema authored here, data generated |
| `vendor/core/` | pure helper modules and test vectors copied from the protocol repository; the code is unchanged, and the only edits are to comments (`scripts/comment-rewrites.ts`, proven by `scripts/comment-guard.ts`) | no |
| `provenance/manifest.json` | protocol commit and sha256 of every synced file | no |
| `examples/` | thirteen scripts and `_shared/` (registry loader, client, launch lookup, log paging, ingress plan, execution rules) | yes |
| `fixtures/`, `test/` | figures from the protocol's own tests, the metadata of the mainnet test tokens, and the offline tests | yes |
| `scripts/` | sync, registry validation, provenance check, link check | yes |

## What is available when

| Capability | Files | Tested offline | Exercised against the deployed contracts (2026-11-29/30) | Not in V1 |
| --- | --- | --- | --- | --- |
| Discover launches, version registry, dedup | [02](02-discovery.md), `examples/01-discover-launches.ts` | decoding and dedup | mainnet: the two test launches; forks | |
| Token reads and metadata check | [03](03-token-data.md), `examples/02-token-info.ts` | metadata verification | mainnet: the test launches (curve phase); forks: a curve and a graduated launch | |
| Trades across curve and pool | [04](04-trades-and-graduation.md), `examples/04-index-trades.ts` | a recorded graduation and the protocol's test vectors | mainnet: curve buys and sells, direct and from Base; forks: the graduating buy, v4 buy and sell | |
| Price, market cap, liquidity, volume, candles | [05](05-market-metrics.md), `examples/05-market-metrics.ts` | yes | mainnet: curve phase; forks: before and after graduation | |
| Quote and build CREATE, BUY, SELL | [06](06-building-transactions.md), `examples/03-quote-and-build.ts` | calldata builders | mainnet: a launch, a curve buy and a curve sell sent; forks: every built transaction sent, Permit2 approvals and v4 included | |
| Track a Base create or buy end to end | [07](07-cross-chain.md), `examples/06-track-cross-chain.ts` | status rules | mainnet: a real CREATE and BUY, both read as `executed` | a Base sell has no tracker |
| Initiate a Base-originated create, buy or sell | [07](07-cross-chain.md), `examples/07-base-create.ts`, `08-base-buy.ts`, `09-base-sell-sign.ts` | builders, the request codec and its golden vectors | mainnet: a CREATE and a BUY sent on Base, a SELL signed; forks: the same. The examples send nothing; settlement is the requester's own call or an executor's ([11](11-independent-execution.md)) | |
| Settle and recover a Base-originated request without MOONA's executor | [11](11-independent-execution.md), `examples/10-settle-request.ts`, `11-execute-sell.ts`, `12-recover-origin-leg.ts`, `13-redeliver-authorization.ts` | the decision rules and the builders, against fake clients | mainnet: `tryCreate`, `tryBuy` and `executeSell` sent by the requesting account; forks: a SELL by an independent executor. Each example decides for one caller and simulates with `eth_call`; nothing is sent | recovery paths not run on mainnet; permissionless LayerZero re-delivery INFERRED |
| Public REST, WebSocket, SDK | [09](09-no-public-api.md) | | | not in V1 |
| Event specification and ABIs | [08](08-events.md), `abis/` | available | available | |

What ran on mainnet, what only on forks (graduation, Uniswap v4 trading) and the transactions themselves: [10](10-limitations-and-open-items.md#deployment-and-what-has-been-exercised).

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | typecheck, offline tests, registry validation, provenance check, link check |
| `npm run typecheck`, `npm test` | the first two on their own |
| `npm run registry:validate` | validate `registry/*.json` against the schema |
| `npm run provenance:verify` | recompute every synced file's sha256 against the manifest |
| `npm run example:discover \| token \| build \| trades \| metrics \| xchain \| base-create \| base-buy \| base-sell \| settle \| execute-sell \| recover-origin \| redeliver` | the thirteen examples; arguments are in each file's header |
| `npm run sync:core -- --core <path>` | MOONA maintainers only: re-sync from the protocol repository; see [VERSIONING.md](../VERSIONING.md) |
