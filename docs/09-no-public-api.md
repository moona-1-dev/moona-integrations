# 09 No public API in V1

**MOONA V1 ships no public REST API, no public WebSocket or realtime service, no API keys and no SDK.**

| Surface | Status in V1 |
| --- | --- |
| Public REST API (`/v1`) | **Not available.** A versioned service is planned; nothing is served. |
| Public WebSocket / realtime channels | **Not available.** Specified as a future surface only. |
| API keys, rate-limit tiers | **Not available.** There is nothing to key. |
| SDK / client library | **Not available.** This repository is not one: its `examples/` are single-purpose scripts, not a published package. |
| MOONA's website and its own server routes | A private backend of the app. Not a published interface, may change with any release without notice, and is rate limited. **Do not build an integration on it.** |

## What integrators do instead

Read the chain. A competent third party can implement every flow in this repository with only:

1. an RPC endpoint for Robinhood Chain (and for Base, for cross-chain activity);
2. the ABIs in [`abis/`](../abis/);
3. the registry in [`registry/`](../registry/).

That is a design requirement of the protocol on Robinhood Chain, not a gap: no MOONA-operated service may sit in the path of a
buy, a sell, a quote or an index there. The protocol's contracts are the quote (`previewBuy`, `previewSell`, the V4 Quoter), the
discovery source (`Launched`, `Graduated`) and the trade log (`Bought`, `Sold`, pool `Swap` with the hook's events).

The Base entry point is the one place where a MOONA service is in the path of **MOONA's own app**: its backend prices a request
and names MOONA's executor, and MOONA's executor settles it. That is a convenience of the app, not a requirement of the
contracts: initiating a Base action needs no MOONA service, and settling one needs only an executor with Robinhood Chain gas,
which an integrator can run. See [07](07-cross-chain.md) for what is open to an integrator and what is not provided here.

## What may come later

A public data API and an SDK are post-release work, to be planned separately. When they exist they will be additive
conveniences that integrators can choose; the chain-only route will remain complete. Nothing here should be read as a
commitment to a date or a shape.
