# 03 Token data

Runnable form: [`examples/02-token-info.ts`](../examples/02-token-info.ts).

## On-chain reads

| What | Read | Notes |
| --- | --- | --- |
| Launch record | `MoonaFactory.launchOf(curve)` | `exists` is false for anything the factory did not launch. Use it to match a curve to its version. |
| ERC-20 fields | `name()`, `symbol()`, `decimals()`, `totalSupply()` on the token | 18 decimals. `totalSupply()` is the **current** supply: supply is minted once and can only fall (burns). |
| Curve of a token | `MoonaToken.curve()`; `MoonaCurve.token()`, `MoonaCurve.factory()` | |
| Stage | `MoonaCurve.graduated()`, `publicTradingOpen()`, `readyToGraduate()` | `MoonaToken.graduated()` is the same fact on the token. |
| Curve state | `trackedQuote()`, `trackedTokens()`, `getReserves()`, `phantomQuote()`, `graduationThreshold()`, `launchedAt()` | `getReserves()` returns `(phantomQuote + trackedQuote, trackedTokens)`. |
| Launch terms | `baseFeeBps()`, `creatorTaxBps()` on the curve; `MoonaFactory.previewLaunchEconomics()` for the version | Per-launch and per-version immutables. |
| Creator Buy | `MoonaToken.creatorVault()`; `MoonaCreatorVault.vestedAmount()`, `releasable()` | Linear release, no cliff, to the creator. |
| Pool of a graduated token | `MoonaLocker.positionOf(token)` | Returns the pool key, the full-range tick bounds and `exists`. |
| Metadata commitment | `MoonaToken.metadataHash()` and `MoonaFactory.MetadataAnchored` | See below. |

Identify a launch by its curve; resolve the token from `launchOf`.

## Metadata

The chain stores a **hash and a URI**, never the document.

- `MoonaFactory.MetadataAnchored(curve, token, metadataURI, metadataHash)` carries the URI and the hash. The factory accepts
  only `ipfs://` followed by a lower-case CIDv1 in base32 (no path, query or fragment) and refuses anything else
  (`MetadataURIInvalid`).
- `metadataHash` is the **keccak-256 of the exact document bytes**. Fetch the bytes, hash them, compare; only then parse.
- The document (V1 shape) is JSON with exactly these keys: `name`, `symbol`, `description`, `image` (an `ipfs://` CIDv1
  URI) and `links` with optional `website`, `x`, `telegram` (https only, no credentials). Any other key makes the document
  invalid. The protocol's constants: the document is at most 32 KiB; the image at most 2 MiB and PNG, JPEG or WebP.
- MOONA publishes no IPFS gateway for integrators. Resolve the CID through a gateway you trust. The vendored
  `metadataGatewayResourceUrl` refuses non-CID values and non-http(s) gateways.
- The metadata of MOONA's two mainnet integration test tokens is in
  [`fixtures/mainnet-test-tokens/`](../fixtures/mainnet-test-tokens/README.md), byte-exact, with its CIDs and hashes. It is
  not retrievable over IPFS until MOONA's own IPFS node runs; use these files to test a resolver meanwhile.
- Launches made with `launchAndAllocate` (no URI) have only the hash.

All of these rules are in [`vendor/core/metadata.ts`](../vendor/core/metadata.ts), copied unchanged from the protocol
repository; `checkMetadata` in the example applies hash-then-parse.

## Fees a token advertises

A token's trading fee is `baseFeeBps + creatorTaxBps` of the ETH side, on both buys and sells, on the curve and in the
pool. See [05](05-market-metrics.md#fees-in-one-place) and [06](06-building-transactions.md#fees-and-slippage).
