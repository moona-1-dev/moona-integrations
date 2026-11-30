# Metadata of MOONA's mainnet integration test tokens

The exact bytes behind the `metadataURI` and `metadataHash` of the two tokens MOONA launched to validate integrations.
Use them to check a metadata resolver: the keccak-256 of a document is the hash anchored on chain, and its CIDv1
(raw codec, sha2-256) is the URI anchored on chain. `test/test-token-metadata.test.ts` checks both, offline.

| File | Token | `metadataURI` | `metadataHash` (keccak-256 of the bytes) |
| --- | --- | --- | --- |
| `MTEST.json` | MOONA Integration Test (MTEST) | `ipfs://bafkreich7u5ctskkxinf6eygdp7v4w32hjvzge6usiojqr6v7igqs6gftm` | `0x1c99e7893888735e4805a021e1c650fb203a6d3b8ea674241b90916aa7cf4bfb` |
| `MTESTB.json` | MOONA Integration Test B (MTESTB) | `ipfs://bafkreigrr63d43ghd3vrosdbhna6fu6ew6d4ggw55rkrznmls4yoeizvx4` | `0x13fb7c5e2c83d3b06fa36b0b1f68df0c7ce6e99cb610c2316212d64f325c5d75` |
| `image.jpg` | the `image` of both documents | `ipfs://bafkreiak33xaufs4w3lrxcpcra5spco7xw2pvr4pxkuztwes2bkpxcnq5i` | |

**Not retrievable over IPFS yet.** No IPFS node provides these CIDs at the moment, so a gateway request for them does
not resolve. MOONA imports these exact bytes into its own IPFS node when its production services start; until then, resolve
them from this directory. The files must stay byte-exact: no reformatting, no trailing newline.
