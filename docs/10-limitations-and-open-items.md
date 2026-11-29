# 10 Limitations and open items

Everything undeployed, undecided, unverified or inconsistent that an integrator should know. Each item says where it comes
from. The protocol commit this repository was synced from is in [`provenance/manifest.json`](../provenance/manifest.json).

## Deployment and what has been exercised

- **Deployed on 2026-11-29.** Robinhood Chain (4663): version `v1`, from block 125828167. Base (8453): `v1-base-ingress`, bound
  to `v1`, from block 63870090. The addresses and runtime code hashes in `registry/` come from the protocol's deployment record
  (the commit in [`provenance/manifest.json`](../provenance/manifest.json)); nothing was typed by hand.
- **Read-only on mainnet**, with the examples, against the deployed contracts: discovery (`01`); a CREATE built by `03` and
  executed as an `eth_call` against the factory; a Base CREATE planned by `07` from live LayerZero and Across quotes; the
  request readers `06`, `10` and `12`.
- **On local forks of both chains at the deployed contracts**, every transaction built by the examples and sent from a test
  account: a launch with metadata, curve buy and sell, the buy that graduates the curve, a Uniswap v4 buy and sell through the
  Universal Router, a Base SELL signed with `09` and executed by an independent executor through `11`, and a Base CREATE request
  from `07`, read back by `10`, `12` and `13`. `02`, `04` and `05` decoded each stage. Cross-chain delivery itself (the Across
  fill and the LayerZero authorization) does not exist on a fork; the protocol's own fork suites cover it, with executors that
  are not MOONA's.
- **Not yet exercised by a real mainnet MOONA trade or cross-chain request.** Until one is, every statement here about how the
  contracts behave rests on their source, the protocol's tests and the forks above.
- Contract source verification on the block explorers is a step of MOONA's release, not a property of every address. Do not
  assume an explorer serves a MOONA contract's source or ABI; use `abis/` and `runtimeCodeHashes`.
- The registry holds no testnet or local addresses.

## Public RPC prerequisites

What an integrator needs from its RPC, and what the chains' official public endpoints did when probed on 2026-11-27 from one
location, with a few read-only calls. These are observations, not published guarantees, and they can change. The official
endpoints are documented by the protocol as not for production; use your own provider for anything sustained.

| | Robinhood Chain (4663) | Base (8453) |
| --- | --- | --- |
| `eth_getLogs` limit | **10,000 matched logs per query**, not a block range: a 1,000,000-block range over a sparse address returned 8,141 logs, a 100,000-block range over a busy one failed with `logs matched by query exceeds limit of 10000`. The registry's `getLogsMaxRange` (10,000 blocks) is the protocol's assumption, not what this endpoint enforces. | not measured |
| Log and header history | served at least 30 days back (deeper not tested) | not measured |
| Historical **state** (`eth_getBalance` at an old block) | only about 6,000 to 7,500 blocks behind head, roughly 11 to 13 minutes; a block 1 day old, 1 week old and 30 days old all failed with `historical state ... is not available`. `eth_call` was not tested; expect the same. | not measured |
| `safe` and `finalized` tags | served (about 6,000 to 8,000 and 10,000 to 11,000 blocks behind head in three samples, roughly 10 to 13 and 17 to 20 minutes) although the registry says `hasSafeFinalizedTags: null` | served (about 160 and 5,800 blocks behind head) |
| Block time | about 9 to 10 blocks per second | about 0.2 s per block from block headers. The registry's `blockTimeMs: 2000` is copied from the protocol's chain configuration (the registry is generated from it and is not edited here); the observation differs, so measure before converting Base blocks to seconds. |
| Rate limiting | none seen in 26 requests, 1.5 s apart | `429 request limit reached`, with `x-ratelimit-limit: 5` (about 5 requests per second), on the fourth request; probing stopped there |

What follows for each task:

- **Log history from a version's `deploymentBlock`** (discovery, trades, cross-chain tracking) needs a provider that serves
  `eth_getLogs` that far back. Filter by the MOONA addresses and by indexed topics, and split a range in half when the endpoint
  reports the result limit. An unfiltered scan is not viable: one `Transfer` topic over all addresses returned 5,817 logs in
  1,000 blocks on 4663.
- **State at an old block** (for example a price or `totalSupply()` as of block N) needs an **archive** provider. The official
  4663 endpoint keeps only minutes of state, so a time series older than that has to be rebuilt from events.
- **Settled data.** Use `head - reorgDepthBlocks` from the registry for display. Use the `finalized` tag for anything that
  credits value, if your provider serves it, and fall back to a deeper registry depth if it does not. Do not copy the indexing
  window of MOONA's reference indexer (below).
- **Base** needs its own provider: the public endpoint's request limit rules out polling it.
- **Sending** needs `eth_sendRawTransaction` and `eth_estimateGas`, which were not probed. Simulate a built transaction with
  `eth_call` against the live contracts before sending it.
- No USD price is published for Robinhood Chain: bring your own ETH/USD source.

## Undecided in the protocol

- **Market-cap valuation semantics.** `docs/05` states exactly what the protocol computes: price times the current `totalSupply()`
  in every phase, so the figure falls at graduation with no trade ([05](05-market-metrics.md#market-cap)). No circulating-supply figure
  and no fully diluted value is computed; the protocol says fully diluted value is not a MOONA concept: do not publish an "FDV" or
  "circulating" figure as a MOONA metric. Valuation semantics are subject to a separate product decision; any change will be
  recorded in the [CHANGELOG](../CHANGELOG.md).
- **EIP-7702 delegates for Base sells.** The approved list is empty and no entry is to be invented, so MOONA's own components
  refuse every delegated Base account for a Base sell (the contracts themselves do not; see [07](07-cross-chain.md)).

## Unverified

- **`safe` and `finalized` block tags on Robinhood Chain** are `null` (unverified) in the registry. They were served on
  2026-11-27 (table above), which is an observation, not a guarantee.
- **The PoolManager** is the Uniswap v4 PoolManager at an address that is not one of the vanity addresses Uniswap uses on other
  chains. The protocol's verification (2026-09-04) recorded 24,009 bytes of runtime code with hash
  `0xbd3881180b547f5fe817545743cfb4343e96b1bc6640dcd70c106b0066e95626`, no proxy pattern, and the released v4-core interface (by
  selector). That hash was re-read from the chain on 2026-11-27 and is unchanged. A read-only comparison on the same date found the
  runtime code byte-identical to Uniswap's PoolManagers on Ethereum and Base except one 20-byte range holding each contract's own
  address (an immutable), which is why the three code hashes differ: the code equals upstream apart from its own address. It was
  not compared with a build of a v4-core release. This is an observation, not an attestation. Take the PoolManager from the version's hook or graduator (`poolManager()`), not
  from a list of canonical addresses, and do not reuse this hash on another chain.
- **The Universal Router encoding** is MOONA's working encoding, exercised on a local fork of Robinhood Chain, not a published
  Uniswap specification. The recorded swaps cannot tell the six-field swap tuple from a five-field one, because every MOONA pool
  has native ETH (the zero address) as `currency0` (an inference from re-decoding the data, not a statement by the router's
  authors). No MOONA pool exists on mainnet, so it is unproven live. Simulate with `eth_call` against the live router before
  sending. An alternative with less uncertainty is a direct `PoolManager.unlock` through a callback contract you deploy: the hook
  applies no sender allowlist, and the protocol's cross-chain receiver and sell router are reference implementations of the swap
  call. That means owning and auditing a contract.
- **Cross-chain behaviour live.** Settlement by an executor other than MOONA's, a buyer or seller settling their own request,
  and Across's live quote for a request that carries the protocol's message are exercised only in the protocol's tests (with a
  non-MOONA executor named in the dual-chain fork tests), not on a live network.
- **The Base builders** (`examples/07` to `09`) and the settlement and recovery examples (`10` to `13`) are tested offline only, with a fake chain client and a fake Across answer built from
  the shape the protocol's own parser reads. They have not run against a live ingress, the live LayerZero endpoint or Across's live
  API, none of which serves a MOONA deployment yet. The SpokePool's `fillDeadlineBuffer()` (21,600 s) and `depositQuoteTimeBuffer()`
  (3,600 s) were read from the Base pool on 2026-11-27; they are Across governance's to change.
- The Across SpokePool is a proxy that Across governance can upgrade; the registry records its address, not a code hash.

## Finality

- The registry declares a reorg depth of **200 blocks** on Robinhood Chain (about 20 s) and 64 on Base, but MOONA's reference
  indexer runs on a framework whose window is 30 to 60 blocks on both chains. A reorg deeper than that window is not rolled back
  there: it logs `unrecoverable reorg`, retries and exits, and after a restart the orphaned rows stay. This is an accepted
  risk of that indexer. Contract logic uses `block.timestamp`, so a reorg changes no contract rule.
- The registry depth is a consumer policy, not a finality statement about the chain. See the RPC prerequisites above for the
  `finalized` tag.

## Cross-chain execution

[07](07-cross-chain.md) has what the contracts allow and who may act; [11](11-independent-execution.md) has the procedures, costs and
MOONA's executor. What remains open or unproven:

- MOONA's executor address is unpublished and MOONA makes no commitment to settle requests built by others. A request bound to it,
  or a SELL, depends on it; see [11](11-independent-execution.md#executor-availability-and-its-limits).
- A Base SELL cannot reach MOONA's executor: the only intake for signatures is MOONA's private backend. An executor you run needs its own intake.
- A CREATE whose metadata MOONA did not pin shows in MOONA's own app without image or description.
- Only EOAs and EIP-7702 accounts that send the transaction themselves can create or buy from Base; Safe, ERC-4337 and routed flows
  cannot. Contract wallets cannot sign a Base sell either ([07](07-cross-chain.md#the-path-as-implemented)).
- This repository ships a tracker for CREATE and BUY, builders for the Base CREATE and BUY transactions and the SELL typed data, and
  single-shot decide-and-simulate examples for settlement and recovery (`10` to `13`). It ships no SELL tracker and no executor, and none of
  these sends anything.
- The protocol's position is that MOONA makes no public claim that Base trades can be built and executed without MOONA's own
  service until that is verified live. These pages record what the contracts allow, not that claim.
- Gas of `tryCreate` and `tryBuy` is **UNMEASURED** here (earlier-tree records are quoted in
  [11](11-independent-execution.md#costs-and-prerequisites), with their limits). Measured on the forks above, one run each: the
  ingress's `create` 949,810 on Base; `executeSell` of a graduated token 286,620 on Robinhood Chain. Gas depends on state; budget
  with margin.
- That any account may re-deliver a verified LayerZero packet through the endpoint is **INFERRED** (the endpoint is not in the protocol's
  source); what Across does with an unfilled deposit, and when, is **UNVERIFIED** beyond the contracts' own rules.
- The cross-chain contracts are deployed and tested on local forks; no real cross-chain request has been sent to them yet.
- The messaging-layer authentication configuration is fixed at deployment in the adapter (`rhAuth` in the registry), and is not
  restated here.

## Gaps in the protocol's own materials

Classified so that a documentation defect is not mistaken for a functional limitation.

**Documentation inconsistencies** (no functional effect; names and signatures are correct):

1. Source-line citations in the protocol's event documentation have drifted: 9 of its 40 line citations point at the wrong line at
   the recorded commit. Use names, not line numbers.
2. The protocol's pinned list of documented events omits four events that these documents present as trading-relevant
   (`PoolFeeRatesRecorded`, `TradeFeeCharged`, `FeesFlushed` on the hook, `HookFeesSettled` on the fee escrow). All four are in the
   exported ABIs and in `abis/events.json`, which is generated from the ABIs themselves. The only gap is that a future rename
   would not be caught by the protocol's own check.
3. Two registry notes in the protocol's configuration were stale when this list was written: `hasSafeFinalizedTags: null` (tags
   are served) and the PoolManager's "bytecode to be confirmed" (the question is closed, above). Both are corrected in the
   deployed registry.

**Functional limitations** (they change what an integrator can rely on):

4. The reference indexer's reorg window is shorter than the declared depth (above).
5. The funding adapter is outside the protocol's public ABI set, though decoding `Requested.ticket` needs its ABI. It is vendored
   here from the protocol's generated ABI package.

**Evidence limitations** (not defects): the Universal Router encoding (above), and every live-network statement in
[07](07-cross-chain.md).

## Open items

- **Registry population:** done on 2026-11-29 from the deployment record
  ([VERSIONING.md](../VERSIONING.md#filling-the-registry-after-deployment)).
- **MOONA's executor address** is not published; see [Cross-chain execution](#cross-chain-execution).
