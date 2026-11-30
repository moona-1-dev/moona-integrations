# 10 Limitations and open items

What is undecided, unverified or limited, and what has been exercised where. The protocol commit this repository was synced
from is in [`provenance/manifest.json`](../provenance/manifest.json).

## Deployment and what has been exercised

- **Deployed on 2026-11-29.** Robinhood Chain (4663): version `v1`, from block 125828167. Base (8453): `v1-base-ingress`, bound
  to `v1`, from block 63870090. The addresses and runtime code hashes in `registry/` come from the protocol's deployment record;
  nothing was typed by hand.
- **Read-only on mainnet**, with the examples, against the deployed contracts: discovery (`01`); a CREATE built by `03` and
  executed as an `eth_call` against the factory; a Base CREATE planned by `07` from live LayerZero and Across quotes; the
  request readers `06`, `10` and `12`.
- **On local forks of both chains at the deployed contracts**, every transaction built by the examples and sent from a test
  account: a launch with metadata, curve buy and sell, the buy that graduates the curve, a Uniswap v4 buy and sell through the
  Universal Router, a Base SELL signed with `09` and executed by an independent executor through `11`, and a Base CREATE request
  from `07`, read back by `10`, `12` and `13`. `02`, `04` and `05` decoded each stage. Cross-chain delivery itself (the Across
  fill and the LayerZero authorization) does not exist on a fork; it was exercised on mainnet (next item).
- **Real mainnet transactions (2026-11-29/30)**, from one test wallet, each built by an example, simulated, sent, then read back
  with the examples; no MOONA server, signer or executor took part (the wallet initiated and settled; Across and LayerZero
  delivered):
  - Robinhood Chain: a launch with metadata (MTEST, `03`), a curve buy and a curve sell (`03`), read back by `01`, `02`, `04`
    and `05`.
  - From Base: a CREATE (MTESTB, `07`) and a BUY of MTEST (`08`), each settled by the wallet itself with `tryCreate` /
    `tryBuy` (`10`); a SELL signed with `09` and executed by the wallet with `executeSell` (`11`), paid out on Base by Across
    within seconds. `06` reports both Base requests `executed`; `04` attributes each cross-chain trade to the Base account,
    with its request id.
  - The test tokens and their metadata: [`fixtures/mainnet-test-tokens/`](../fixtures/mainnet-test-tokens/README.md).
- **Graduation and Uniswap v4 trading** are exercised on forks only: no MOONA token has graduated on mainnet.
- Contract source verification on the block explorers is not a property of every address. Do not assume an explorer serves a
  MOONA contract's source or ABI; use `abis/` and `runtimeCodeHashes`.

### The mainnet test transactions

Real transactions to inspect or replay the examples against. Tokens on Robinhood Chain: **MTEST**
[`0x2c0be3057c6d99a093370E1042bd67B30CE1c2F7`](https://robinhoodchain.blockscout.com/token/0x2c0be3057c6d99a093370E1042bd67B30CE1c2F7) (curve
[`0xD67114848C916a0d7577946AeABa7c1cdb6eab79`](https://robinhoodchain.blockscout.com/address/0xD67114848C916a0d7577946AeABa7c1cdb6eab79)), launched there;
**MTESTB** [`0x275C6a55ccE7B7DFfCea87476cdF53044034c2Cb`](https://robinhoodchain.blockscout.com/token/0x275C6a55ccE7B7DFfCea87476cdF53044034c2Cb) (curve
[`0x955581CdD86F824863E1657260864EAE98aA069e`](https://robinhoodchain.blockscout.com/address/0x955581CdD86F824863E1657260864EAE98aA069e)), created from Base.
Every transaction below was sent by the test wallet, except the delivery legs, which Across relayers and LayerZero's executor sent.

| Step | Chain | Transaction | Built by |
| --- | --- | --- | --- |
| Launch MTEST, with metadata | 4663 | [`0xdeaf0207…`](https://robinhoodchain.blockscout.com/tx/0xdeaf020710e9ec16a849dafe4eef94641948b550e3dbf2a047d7f8b23b1878bc) | `03` |
| Curve buy, 0.001 ETH | 4663 | [`0x2ea151ec…`](https://robinhoodchain.blockscout.com/tx/0x2ea151ecfd2d3710f3072082adf5fb5d52cdd9045b80cb62281fdcc4313fdf15) | `03` |
| Approve the curve, then curve sell | 4663 | [`0x487e01ba…`](https://robinhoodchain.blockscout.com/tx/0x487e01ba6b4709e0c9ab04068c454d6fd568e3a55542a06c683e6c56172ab18c), [`0x9c5435eb…`](https://robinhoodchain.blockscout.com/tx/0x9c5435eb80bad19f70bc396a975f79ab4588e107ec2209f6ac6dbbc3ebcdcf01) | `03` |
| CREATE request (MTESTB) | 8453 | [`0xde28319b…`](https://basescan.org/tx/0xde28319b235ca3427de4ff23456a39938cb6cdfb11431320fe9c63dbb116222c) ([LayerZero](https://layerzeroscan.com/tx/0xde28319b235ca3427de4ff23456a39938cb6cdfb11431320fe9c63dbb116222c)) | `07` |
| Delivery: Across fill, LayerZero authorization | 4663 | [`0xd995de89…`](https://robinhoodchain.blockscout.com/tx/0xd995de89d6762aafe94c7cf32dd80f672cd1e3948f45b17bdf650d97d06c5e21), [`0x2f138564…`](https://robinhoodchain.blockscout.com/tx/0x2f138564b3adc0f701fea6c57bbd6df55f54078d708192e204fef8f617cdb368) | |
| `tryCreate` by the requester | 4663 | [`0x24f90248…`](https://robinhoodchain.blockscout.com/tx/0x24f9024856199e21853bc6d8a3e674d786d1cd925f68363eab414b27f1882f5a) | `10` |
| BUY request (MTEST, 0.002 ETH) | 8453 | [`0x8961267f…`](https://basescan.org/tx/0x8961267faaac7a572e7161e07f12b8339c9102d99c9661349249ffcc9e1e3d17) ([LayerZero](https://layerzeroscan.com/tx/0x8961267faaac7a572e7161e07f12b8339c9102d99c9661349249ffcc9e1e3d17)) | `08` |
| Delivery: Across fill, LayerZero authorization | 4663 | [`0x3345421e…`](https://robinhoodchain.blockscout.com/tx/0x3345421e9e1ff563d4e9c1810efb6ac3ba9231750fad23b003fb05ec32faeb24), [`0x04d5b231…`](https://robinhoodchain.blockscout.com/tx/0x04d5b23142adad06283fda73f796f5971b999d024571e56725881eea16a6f916) | |
| `tryBuy` by the buyer | 4663 | [`0x37aebd0f…`](https://robinhoodchain.blockscout.com/tx/0x37aebd0f6d99e65f347f26ce5f2d9f310fb6a31c43ec308a9e41daacd1f447ab) | `10` |
| `executeSell` by the seller (intent signed with `09`) | 4663 | [`0x2dcf4f8e…`](https://robinhoodchain.blockscout.com/tx/0x2dcf4f8ee64176a5516d239d5b5f96387df691e3e468366485f2fd40836e673c) | `11` |
| Return leg: Across fill paying the seller | 8453 | [`0x25443a22…`](https://basescan.org/tx/0x25443a22f9b96f38c0c79268c2325c2ad9b2b275dcaab97f3b5627b9cc7e9139) | |

What each Base request paid outside MOONA, read from the transactions (`Requested` and the transaction value):

| Request | Sent on Base | LayerZero messaging fee | Across relay fee | Delivered on Robinhood Chain |
| --- | --- | --- | --- | --- |
| CREATE | 0.003199995194875155 ETH | 0.000175059157037038 ETH | 0.000024936037838117 ETH | 0.003 ETH, the creation fee |
| BUY | 0.002195997801589863 ETH | 0.000175003026477038 ETH | 0.000020994775112825 ETH | 0.002 ETH, spent on the curve |
| SELL return | - | - | 0.000008 ETH (`bridgeFee`, under the signed cap) | 0.0019602 ETH deposited, 0.0019522 ETH paid on Base |

## Public RPC prerequisites

What an integrator needs from its RPC, and what the chains' official public endpoints did when probed on 2026-11-27 from one
location, with a few read-only calls. These are observations, not published guarantees, and they can change. The official
endpoints are not meant for production; use your own provider for anything sustained.

| | Robinhood Chain (4663) | Base (8453) |
| --- | --- | --- |
| `eth_getLogs` limit | **10,000 matched logs per query**, not a block range: a 1,000,000-block range over a sparse address returned 8,141 logs, a 100,000-block range over a busy one failed with `logs matched by query exceeds limit of 10000`. The registry's `getLogsMaxRange` (10,000 blocks) is a paging size, not what this endpoint enforces. | not measured |
| Log and header history | served at least 30 days back (deeper not tested) | not measured |
| Historical **state** (`eth_getBalance` at an old block) | only about 6,000 to 7,500 blocks behind head, roughly 11 to 13 minutes; a block 1 day old failed with `historical state ... is not available`. Expect the same for `eth_call`. | not measured |
| `safe` and `finalized` tags | served (roughly 10 to 20 minutes behind head) | served |
| Block time | about 9 to 10 blocks per second | about 0.2 s per block |
| Rate limiting | none seen in 26 requests, 1.5 s apart | `429 request limit reached` on the fourth request (about 5 requests per second) |

What follows for each task:

- **Log history from a version's `deploymentBlock`** (discovery, trades, cross-chain tracking) needs a provider that serves
  `eth_getLogs` that far back. Filter by the MOONA addresses and by indexed topics, and split a range in half when the endpoint
  reports the result limit (the examples do, [02](02-discovery.md)). An unfiltered scan is not viable: one `Transfer` topic over all addresses returned 5,817 logs in
  1,000 blocks on 4663.
- **State at an old block** (for example a price or `totalSupply()` as of block N) needs an **archive** provider. The official
  4663 endpoint keeps only minutes of state, so a time series older than that has to be rebuilt from events.
- **Settled data.** Use `head - reorgDepthBlocks` from the registry for display, and the `finalized` tag for anything that
  credits value.
- **Base** needs its own provider: the public endpoint's request limit rules out polling it.
- **Sending:** simulate a built transaction with `eth_call` against the live contracts before sending it.
- No USD price is published for Robinhood Chain: bring your own ETH/USD source.

## Undecided in the protocol

- **Market-cap valuation semantics:** what is computed today is in [05](05-market-metrics.md#market-cap). Do not publish an
  "FDV" or "circulating" figure as a MOONA metric.
- **EIP-7702 delegates for Base sells.** The approved list is empty, so MOONA's own components refuse every delegated Base
  account for a Base sell (the contracts themselves do not; see [07](07-cross-chain.md)).

## Unverified

- **The PoolManager** is the Uniswap v4 PoolManager at an address that is not one of the vanity addresses Uniswap uses on other
  chains. Its runtime code (24,009 bytes, hash `0xbd3881180b547f5fe817545743cfb4343e96b1bc6640dcd70c106b0066e95626`, re-read
  2026-11-27) is byte-identical to Uniswap's PoolManagers on Ethereum and Base except the 20 bytes holding each contract's own
  address. It was not compared with a build of a v4-core release. Take the PoolManager from the registry and check its code hash;
  do not reuse this hash on another chain.
- **The Universal Router encoding** is MOONA's working encoding, exercised on forks, not a published Uniswap specification. No
  MOONA pool exists on mainnet yet, so it is unproven live: simulate with `eth_call` against the live router before sending. An
  alternative with less uncertainty is a direct `PoolManager.unlock` through a callback contract you deploy (the hook applies no
  sender allowlist), which means owning and auditing a contract.
- **Across** documents the `suggested-fees` endpoint the Base examples use as a legacy API ([07](07-cross-chain.md#the-across-api)).
  The SpokePool's `fillDeadlineBuffer()` (21,600 s) and `depositQuoteTimeBuffer()` (3,600 s) were read from the Base pool on
  2026-11-27; they are Across governance's to change. The SpokePool is a proxy Across governance can upgrade; the registry records
  its address, not a code hash.
- That any account may re-deliver a verified LayerZero packet through the endpoint is **INFERRED** from the endpoint's public
  interface; what Across does with an unfilled deposit, and when, is **UNVERIFIED** beyond the contracts' own rules.

## Finality

- The registry declares a reorg depth of **200 blocks** on Robinhood Chain (about 20 s) and **900** on Base (about 180 s).
  MOONA's own indexer rolls back a shorter window on Robinhood Chain (30 blocks); a deeper reorg is not repaired there.
  Contract logic uses `block.timestamp`, so a reorg changes no contract rule.
- The registry depth is a consumer policy, not a finality statement about the chain.

## Cross-chain execution

[07](07-cross-chain.md) has what the contracts allow and who may act; [11](11-independent-execution.md) has the procedures and
costs.

- MOONA's executor address is not published, and MOONA makes no commitment to settle requests built by others. A request or a
  SELL intent that names it depends on it; see [11](11-independent-execution.md#executor-availability-and-its-limits).
- A Base SELL cannot reach MOONA's executor: its only intake for signatures is MOONA's private backend. An executor you run needs
  its own intake, or the seller submits.
- A CREATE whose metadata MOONA did not pin shows in MOONA's own app without image or description.
- Only EOAs and EIP-7702 accounts that send the transaction themselves can create or buy from Base; Safe, ERC-4337 and routed
  flows cannot. Contract wallets cannot sign a Base sell either ([07](07-cross-chain.md#the-path-as-implemented)).
- Example 06's request count grows with chain history (it rescans from deployment, one query per receiver event per window);
  it is a reference for the status rules, not a tracker for scale ([07](07-cross-chain.md)).
- This repository ships a tracker for CREATE and BUY, builders for the Base CREATE and BUY transactions and the SELL typed data,
  and single-shot decide-and-simulate examples for settlement and recovery (`10` to `13`). It ships no SELL tracker and no
  executor, and none of these sends anything.
- Gas measured on mainnet, one run each (gas depends on state; budget with margin): the ingress's `buy` 901,841 and `create`
  949,918 on Base; `tryCreate` 4,587,922, `tryBuy` 373,168 and `executeSell` 247,624 on Robinhood Chain (a curve
  token; 286,620 for a graduated one on a fork).
- The funding adapter is outside the protocol's public ABI set, though decoding `Requested.ticket` needs its ABI; it is vendored
  in [`vendor/core/MoonaAcrossV3Adapter.ts`](../vendor/core/MoonaAcrossV3Adapter.ts).

## Open items

- **MOONA's executor address** is not published; see [Cross-chain execution](#cross-chain-execution).
- **Metadata of the integration test tokens** is not retrievable over IPFS until MOONA's IPFS node runs; the exact bytes are in
  [`fixtures/mainnet-test-tokens/`](../fixtures/mainnet-test-tokens/README.md).
