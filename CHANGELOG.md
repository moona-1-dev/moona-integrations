# Changelog

Format: one entry per release, naming the protocol commit it was synced from and the factory versions in the registry
([VERSIONING.md](VERSIONING.md)).

## 0.2.0

- Protocol commit: `134017f3d992d7e5bfb765f528067f13a698a913`. Registry: version `v1` on Robinhood Chain (4663), from block
  125828167; ingress deployment `v1-base-ingress` on Base (8453), bound to `v1`, from block 63870090. Both deployed on
  2026-11-29; addresses and runtime code hashes come from the protocol's deployment record.
- ABIs unchanged. `vendor/core/metadata.ts` gains the protocol's metadata-document check (`verifiedTokenMetadataDocument`) and
  exports its base32 and varint readers; one comment rewrite added for it.
- The examples were run against the deployed contracts: on local forks of both chains, where every transaction they build was
  sent (launch, curve trades, graduation, v4 trades, a Base CREATE request, a Base SELL executed by an independent executor), and
  on mainnet, where one test account sent the transactions they built (a launch, a curve buy and sell, a CREATE and a BUY from
  Base settled with `tryCreate` and `tryBuy`, a Base SELL executed with `executeSell`), with no MOONA server or executor involved.
  `docs/10` lists the transactions; `docs/01` and `docs/10` say what ran where. Graduation and v4 trading remain fork-only.
- `fixtures/mainnet-test-tokens/`: the byte-exact metadata documents and image of the two mainnet test tokens, checked offline
  against their on-chain hashes and CIDs (`test/test-token-metadata.test.ts`).
- `getLogsPaged` (`examples/_shared/logs.ts`): a window the endpoint refuses as too large (`isLogLimitError`: the official
  Robinhood Chain wording and common provider wordings) is queried again as its two halves, recursively down to one block;
  other errors, rate limits included, are thrown unchanged. Deterministic tests in `test/log-paging.test.ts`.
- Example 06's scaling limit is documented (`docs/07`, `docs/10`); the single-query alternative is described, not built.
- Contacts: security reports to security@moona.lol (`SECURITY.md`), integration questions to dev@moona.lol.
- README "Mainnet integration evidence": explorer links to the live CREATE, BUY and SELL on Robinhood Chain and from Base, the
  delivery legs, and what stays fork-only; `docs/10` links every hash and lists the LayerZero and Across fees each request paid.
  The README states that Robinhood Chain and Base are V1's initial networks.
- README header: the MOONA banner (`assets/moona-banner.png`, linking to moona.lol), the tagline and the official channels
  (website, X, Telegram, community).
- Documentation reviewed for an external integrator: duplicated and outdated statements removed, gas figures measured on
  mainnet, the Across API's status, the Base reorg depth, and no reference to files outside this repository.
- MOONA's executor address is not published (it is not in the registry): the earlier "published at deployment, pending" wording
  is corrected everywhere.
- Tests that asserted the empty pre-deployment registry now use an explicit not-deployed registry, so the examples' refusal on a
  chain with no deployment stays tested; `MOONA_INTEGRATIONS_REGISTRY_DIR` points the examples at another registry copy.

## 0.1.0 (never released; pre-deployment)

- Protocol commit: `49b2a8e63a8fae1cc195a6785bd0cca68a93210e`. Registry: no versions on 4663, no ingress deployments on 8453
  (nothing deployed).
- ABIs of the protocol's 15 public contracts, `abis/events.json`, `abis/index.json`.
- Deployment registry for Robinhood Chain (4663) and Base (8453), with a JSON Schema.
- Documentation: discovery, token data, trades and graduation, market metrics, building transactions, cross-chain, events,
  the no-public-API statement, limitations and open items.
- Six examples (discover launches, token info, quote and build, index trades, market metrics, track a cross-chain request)
  and offline tests against the protocol's own test vectors and a recorded graduation.
- Sync, registry validation, provenance and link checks.
- MIT license (`LICENSE`) and third-party notices (`NOTICE`). The security contact is pending: see `SECURITY.md`.
- Vendored TypeScript has its comments rewritten for publication by `scripts/sync-core.ts` (`public-comments/1`): code is
  unchanged, which `scripts/comment-guard.ts` proves, and the manifest records the blob, written-file and comment-free hashes.
- Documentation corrected on Base-originated actions (what can be initiated, who settles, what happens if an executor is
  down) and on public RPC prerequisites.
- Base initiation: the protocol's request codec is vendored (`vendor/core/codec.ts`, through `scripts/sync-core.ts`, with the
  golden commitment vectors transcribed into `fixtures/core-test-data.ts`), and three examples build or sign without ever sending:
  `examples/07-base-create.ts`, `08-base-buy.ts` (calldata of `MoonaBaseIngress.create` and `.buy`) and `09-base-sell-sign.ts` (the
  EIP-712 `SellIntent`). Each refuses what the contracts would revert on and names the rule; the executor is an explicit input
  (MOONA's executor address will be published in the registry at deployment, pending). MOONA's own windows and margins are labelled
  example defaults. Offline tests cover the calldata, the value, the commitment and the digest.
- `docs/05` (market cap): the provisional label is removed and the current implementation is stated without change: price times
  the current `totalSupply()` in every phase, so the figure falls at graduation with no trade (34.40 % of the initial supply is
  burned at the reference parameters; about 28.8 ETH becomes about 18.9 ETH at the same price); the other burn sites; no
  circulating-supply figure and no fully diluted value. Valuation semantics are subject to a separate product decision; any change
  will be recorded here.
- Documentation corrections: what was and was not confirmed about the PoolManager's bytecode (equal to Uniswap's on Ethereum and
  Base except its own address; not compared with a release build), and that the registry's Base `blockTimeMs` is the protocol
  configuration's value while observed Base blocks are about 0.2 s.
- `docs/07`, `docs/10`: how MOONA's executor behaves at the recorded commit (finds Base requests from events, settles any
  CREATE and any BUY naming it, no public intake for SELL signatures; not yet a commitment, address unpublished), and how a CREATE
  supplies its own metadata.
- Independent execution of Base CREATE, BUY and SELL with the existing signed SELL intents (the seller settling on Robinhood Chain
  themselves is the documented fallback; no new contract, no public intake for SELL signatures, no public API, no SDK; the contracts are
  unchanged). New `docs/11-independent-execution.md`: how an integrator binds its own executor (BUY `payment.executor`,
  SELL nonce bits 96 to 255, CREATE carries one that is not enforced), SELL settlement preconditions, recovery at every failure point (Across
  never fills, LayerZero not delivered, executor down, every SELL failure), who pays what, the zero reward, executor availability limits, and
  operating when MOONA's infrastructure is offline. `docs/07` and `docs/10` now point there instead of repeating it. Four single-shot examples
  that decide for one caller and simulate with `eth_call`, never sending: `10-settle-request.ts`, `11-execute-sell.ts`,
  `12-recover-origin-leg.ts`, `13-redeliver-authorization.ts`, with their decision rules in `examples/_shared/execution-rules.ts` and offline tests
  (`test/execution.test.ts`). Permissionless LayerZero re-delivery is labelled INFERRED; gas of `tryCreate`, `tryBuy` and the ingress is labelled
  UNMEASURED; no core file was added to the vendored set.
