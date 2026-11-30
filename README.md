# MOONA integrations

MOONA is a token launchpad on Robinhood Chain (chain id 4663), with a Base (8453) entry point. Each launch is an ERC-20 with
a bonding curve on Robinhood Chain; when the curve fills it graduates into a Uniswap v4 pool whose liquidity is permanently
locked. **Every token has one market, on Robinhood Chain:** Base has no MOONA token, pool or price. A Base user's create, buy or
sell is bridged to Robinhood Chain and executes against that same market.

This repository is what a terminal, indexer, bot or aggregator needs to read and trade MOONA **from the chain alone**, with no
MOONA server. A Base buy or sell is the one flow that needs a second step: it is completed on Robinhood Chain by an executor,
which you can run yourself ([docs/07](docs/07-cross-chain.md), [docs/11](docs/11-independent-execution.md)).

- `abis/`: the ABIs of the contracts an integrator calls, reads or indexes, copied from the protocol's compiler output,
  plus `abis/events.json` (every event with signature and topic0) and `abis/index.json` (where each contract's address comes from).
- `registry/`: the network and contract registry, one JSON file per chain, with a JSON Schema. **The only place deployment
  data lives.**
- `docs/`: how to discover tokens, read them, index trades across the curve and the Uniswap v4 pool, compute price, market
  cap, liquidity, volume and candles, build transactions, and track Base requests.
- `examples/`: thirteen runnable TypeScript scripts ([viem](https://viem.sh) only), one job each: discover launches, read a token,
  quote and build Robinhood Chain transactions, index trades, compute market metrics, track a cross-chain request, build
  (never send) a Base create, a Base buy and the typed data of a Base sell, and, for settling and recovering without MOONA's executor,
  decide what a caller may do and simulate it (`10` to `13`; they never send either).
- `provenance/manifest.json`: the protocol commit every copied file comes from, with sha256 of each file.

## No API, no SDK

MOONA V1 ships **no public REST or WebSocket API and no SDK.** Integrators read the chain through their own RPC, using the
ABIs and registry here. See [docs/09-no-public-api.md](docs/09-no-public-api.md). The `examples/` are examples, not a library.

## Status

**Deployed on 2026-11-29:** MOONA V1 on Robinhood Chain (chain 4663, version `v1`, from block 125828167) and its Base entry
point (chain 8453, `v1-base-ingress`, from block 63870090). Every address and runtime code hash is in `registry/`. How far each
part has been exercised is in [docs/10-limitations-and-open-items.md](docs/10-limitations-and-open-items.md#deployment-and-what-has-been-exercised):
real mainnet transactions built by the examples (a launch, a curve buy and sell on Robinhood Chain; a CREATE, a BUY and a SELL from
Base, each settled by the requesting account itself), and the full lifecycle, graduation and Uniswap v4 trading included, on local
forks of both chains at the deployed contracts.

| Capability | Status |
| --- | --- |
| ABIs, event specifications, documentation | available |
| Registry schema and validation | available; both chains populated |
| Offline tests: decoding, dedup, price, market cap, liquidity, candles, calldata, status rules | pass offline |
| Discover launches, read tokens, index trades, quote, build Robinhood Chain transactions, track Base creates and buys | run against the registry |
| Initiate a Base create, buy or sell | permissionless to initiate: the examples build the create and buy calldata and the sell typed data, and send nothing; **no executor is provided here, and MOONA's executor address is not published**; a buy or sell is settled by an executor you run or by the user's own Robinhood Chain gas, a create by anyone |
| Public API / SDK | not in V1 |

The per-capability table with files is in [docs/01-getting-started.md](docs/01-getting-started.md#what-is-available-when).

## Quick start

Requires Node.js 22 or later.

```sh
npm install
npm run check                      # typecheck, offline tests, registry validation, provenance, links
export MOONA_RPC_4663=<your Robinhood Chain RPC URL>
npm run example:discover           # every MOONA launch so far
```

Examples read an RPC URL from `MOONA_RPC_4663` / `MOONA_RPC_8453` (bring your own; without it they use the chain's public
endpoint from the registry, which is rate limited). Prerequisites: [docs/01](docs/01-getting-started.md#prerequisites).

## Documentation

| Document | Question it answers |
| --- | --- |
| [01 Getting started](docs/01-getting-started.md) | Prerequisites, the registry, layout, what is available when |
| [02 Discovery](docs/02-discovery.md) | How do I find new tokens without duplicates, across versions and reorgs? |
| [03 Token data](docs/03-token-data.md) | What can I read about a token, and what is its metadata? |
| [04 Trades and graduation](docs/04-trades-and-graduation.md) | How do I index curve and pool trades as one market? |
| [05 Market metrics](docs/05-market-metrics.md) | How are price, market cap, liquidity, volume and candles defined? |
| [06 Building transactions](docs/06-building-transactions.md) | How do I quote and build CREATE, BUY and SELL? |
| [07 Cross-chain](docs/07-cross-chain.md) | What can an integrator initiate from Base, who settles it, and how is a request tracked? |
| [08 Events](docs/08-events.md) | What does each event mean, and how is it keyed? |
| [09 No public API](docs/09-no-public-api.md) | What is, and is not, offered in V1 |
| [10 Limitations and open items](docs/10-limitations-and-open-items.md) | What has been exercised where; RPC prerequisites; what is undecided or unverified |
| [11 Independent execution](docs/11-independent-execution.md) | How do I bind my own executor, settle and recover every failure point, what does it cost, and what keeps working if MOONA is offline? |

## Provenance and versioning

Copied files come from one commit of the MOONA protocol repository, recorded in `provenance/manifest.json`;
`npm run provenance:verify` re-checks every copied file against it. See [VERSIONING.md](VERSIONING.md) for how releases map to
protocol versions. Re-syncing (`npm run sync:core`) needs the protocol repository and is done by MOONA's maintainers.

## License and contacts

- **License:** MIT, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
- **Security contact:** security@moona.lol, **PENDING**: the mailbox is not configured yet and is not monitored. Do not rely on it
  until [SECURITY.md](SECURITY.md) says it is active.
