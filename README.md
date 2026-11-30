<div align="center">

[![MOONA](assets/moona-banner.png)](https://moona.lol)

**One token. One market. One price.**

[Website](https://moona.lol) · [X](https://x.com/moona_launch) · [Telegram](https://t.me/moona_launch) · [Community](https://t.me/moona_community)

</div>

# MOONA integrations

MOONA is a token launchpad on Robinhood Chain (chain id 4663), with a Base (8453) entry point. Each launch is an ERC-20 with
a bonding curve on Robinhood Chain; when the curve fills it graduates into a Uniswap v4 pool whose liquidity is permanently
locked. **Every token has one market, on Robinhood Chain:** Base has no MOONA token, pool or price. A Base user's create, buy or
sell is bridged to Robinhood Chain and executes against that same market. Robinhood Chain and Base are the initial networks of
MOONA V1; future versions are planned to expand to additional networks while keeping that one canonical market and its unified
liquidity.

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
point (chain 8453, `v1-base-ingress`, from block 63870090). Every address and runtime code hash is in `registry/`. What ran
live is below ([Mainnet integration evidence](#mainnet-integration-evidence)); what ran where, forks included, is in
[docs/10](docs/10-limitations-and-open-items.md#deployment-and-what-has-been-exercised).

| Capability | Status |
| --- | --- |
| ABIs, event specifications, documentation | available |
| Registry schema and validation | available; both chains populated |
| Offline tests: decoding, dedup, price, market cap, liquidity, candles, calldata, status rules | pass offline |
| Discover launches, read tokens, index trades, quote, build Robinhood Chain transactions, track Base creates and buys | run against the registry |
| Initiate a Base create, buy or sell | permissionless to initiate: the examples build the create and buy calldata and the sell typed data, and send nothing; **no executor is provided here, and MOONA's executor address is not published**; a buy or sell is settled by an executor you run or by the user's own Robinhood Chain gas, a create by anyone |
| Public API / SDK | not in V1 |

The per-capability table with files is in [docs/01-getting-started.md](docs/01-getting-started.md#what-is-available-when).

## Mainnet integration evidence

On 2026-11-29/30 one test wallet ran CREATE, BUY and SELL on Robinhood Chain and from Base, every transaction built by this
repository's examples. The wallet sent each one itself, the Robinhood Chain settlement of the Base actions included; Across
relayers and LayerZero's executor delivered. No MOONA server, backend or executor took part.

**One market.** Both chains trade the token MTEST
[`0x2c0b…c1F7`](https://robinhoodchain.blockscout.com/token/0x2c0be3057c6d99a093370E1042bd67B30CE1c2F7) through its bonding
curve [`0xD671…ab79`](https://robinhoodchain.blockscout.com/address/0xD67114848C916a0d7577946AeABa7c1cdb6eab79) on Robinhood
Chain: the curve's own history holds all four trades, direct and from Base.

| Action | On Robinhood Chain | On Base |
| --- | --- | --- |
| CREATE on Robinhood Chain: MTEST and its curve | [launch](https://robinhoodchain.blockscout.com/tx/0xdeaf020710e9ec16a849dafe4eef94641948b550e3dbf2a047d7f8b23b1878bc) | |
| BUY and SELL on Robinhood Chain, on the MTEST curve | [buy](https://robinhoodchain.blockscout.com/tx/0x2ea151ecfd2d3710f3072082adf5fb5d52cdd9045b80cb62281fdcc4313fdf15), [sell](https://robinhoodchain.blockscout.com/tx/0x9c5435eb80bad19f70bc396a975f79ab4588e107ec2209f6ac6dbbc3ebcdcf01) | |
| CREATE from Base: the token MTESTB ([`0x275C…c2Cb`](https://robinhoodchain.blockscout.com/token/0x275C6a55ccE7B7DFfCea87476cdF53044034c2Cb)) is created on Robinhood Chain; Base holds no token | [Across fill](https://robinhoodchain.blockscout.com/tx/0xd995de89d6762aafe94c7cf32dd80f672cd1e3948f45b17bdf650d97d06c5e21), [LayerZero delivery](https://robinhoodchain.blockscout.com/tx/0x2f138564b3adc0f701fea6c57bbd6df55f54078d708192e204fef8f617cdb368), [`tryCreate`](https://robinhoodchain.blockscout.com/tx/0x24f9024856199e21853bc6d8a3e674d786d1cd925f68363eab414b27f1882f5a) | [request](https://basescan.org/tx/0xde28319b235ca3427de4ff23456a39938cb6cdfb11431320fe9c63dbb116222c), [LayerZero message](https://layerzeroscan.com/tx/0xde28319b235ca3427de4ff23456a39938cb6cdfb11431320fe9c63dbb116222c) |
| BUY from Base, settled on the MTEST curve | [Across fill](https://robinhoodchain.blockscout.com/tx/0x3345421e9e1ff563d4e9c1810efb6ac3ba9231750fad23b003fb05ec32faeb24), [LayerZero delivery](https://robinhoodchain.blockscout.com/tx/0x04d5b23142adad06283fda73f796f5971b999d024571e56725881eea16a6f916), [`tryBuy`](https://robinhoodchain.blockscout.com/tx/0x37aebd0f6d99e65f347f26ce5f2d9f310fb6a31c43ec308a9e41daacd1f447ab) | [request](https://basescan.org/tx/0x8961267faaac7a572e7161e07f12b8339c9102d99c9661349249ffcc9e1e3d17), [LayerZero message](https://layerzeroscan.com/tx/0x8961267faaac7a572e7161e07f12b8339c9102d99c9661349249ffcc9e1e3d17) |
| SELL from Base (a signed intent), executed on the MTEST curve; 0.0019522 ETH returned to the seller on Base | [`executeSell`](https://robinhoodchain.blockscout.com/tx/0x2dcf4f8ee64176a5516d239d5b5f96387df691e3e468366485f2fd40836e673c): the curve's `Sold` and the Across deposit | [Across fill to the seller](https://basescan.org/tx/0x25443a22f9b96f38c0c79268c2325c2ad9b2b275dcaab97f3b5627b9cc7e9139) |

Live on mainnet: the curve phase and cross-chain delivery in both directions. Graduation, Uniswap v4 trading and the recovery
paths (refunds, re-delivery, cancellation) have run on forks only. Every hash, the fees each request paid, and the forks:
[docs/10](docs/10-limitations-and-open-items.md#the-mainnet-test-transactions).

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
- **Integration questions:** dev@moona.lol.
- **Security reports:** security@moona.lol; see [SECURITY.md](SECURITY.md).
