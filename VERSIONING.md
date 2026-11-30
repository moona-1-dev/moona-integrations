# Versioning and provenance

## What a release of this repository means

A release is tied to **one protocol version set and one commit of the protocol repository**.

- The repository version (`package.json` `version`, tags `v<major>.<minor>.<patch>`) follows semantic versioning of what an
  integrator consumes: the ABIs, the registry schema, the event specification and the documented rules.
  - **Major:** a breaking change to the registry schema, to the ABI of an already-registered version, or to a documented rule.
  - **Minor:** a new factory version or ingress deployment in the registry, a new example or document, an additive ABI change.
  - **Patch:** corrections to documentation or examples; a re-sync that changes no ABI or registry field.
- Each release names, in `CHANGELOG.md`, the protocol commit it was synced from (`provenance/manifest.json` `coreCommit`) and
  the factory versions the registry lists.
- Protocol versions are additive and permanent: a new factory version is a registry **append**, never a rewrite, and an old
  entry stays. A release that adds a version is a minor release. If a new version changes an event's shape, its ABI must be
  kept per version, which is a major change to this repository.

## Provenance

`provenance/manifest.json` records the protocol commit and, for every synced file, its sha256 and its source. Synced files:

| Path | Source | Nature |
| --- | --- | --- |
| `abis/<Contract>.json` | compiler output of the protocol's public contract set | copy |
| `abis/<Contract>.ts` | `abis/<Contract>.json` | generated typed view |
| `abis/index.json`, `abis/events.json` | the ABIs | generated |
| `vendor/core/*` | the protocol repository, from the git blob at the recorded commit | copy; TypeScript files have their **comments** rewritten (`public-comments/1`, `scripts/comment-rewrites.ts`) and code unchanged. The manifest records `sourceSha256` (blob), `sha256` (file as written) and `codeSha256` (the text with every comment removed, equal for both) |
| `registry/<chainId>.json` | the protocol's chain registry for that chain | generated, filtered, checked against the schema |

The contract **selection** is not made here: the sync imports the protocol's own `scripts/export-public-abis.mjs`
(`PUBLIC_CONTRACTS`) and its checks, which require every documented signature to be present in the compiled ABI.
`manifest.json` also lists `references`: protocol test files whose figures `fixtures/core-test-data.ts` transcribes, with their
sha256, so a change there is detected.

Check offline that nothing was edited: `npm run provenance:verify`. For a rewritten file it also recomputes `codeSha256`, so the
file's code is shown to be the protocol's code, and it refuses a comment that still names a private reference.

## Re-syncing from a new protocol commit

MOONA maintainers only: it needs a checkout of the protocol repository, which is not public. An integrator never runs it;
`npm run provenance:verify` is the check available to everyone.

```sh
# 1. In a checkout of the protocol repository at the commit to sync (clean tree), build the contracts:
#      cd packages/contracts && forge build
#    (If the checkout must not be touched, build in a copy and pass its output directory below.)
# 2. In this repository:
npm run sync:core -- --core <path to the checkout> [--contracts-out <path to its contracts out dir>]
npm run check
git diff --stat           # review: ABI diffs are API changes, registry diffs are deployments
```

`--check` writes nothing and fails if any file differs from what that commit produces:
`npm run sync:core -- --core <path> --check`. The script refuses a dirty checkout, because the manifest would then not describe
what was read, and refuses a build whose ABIs fail the protocol's own checks. It never writes inside the protocol checkout. No
path is hardcoded.

## Filling the registry after deployment

MOONA maintainers only, like the re-sync.

1. The protocol's deployment tooling writes the deployed addresses, `deploymentBlock`s and runtime code hashes into the
   protocol's chain registry. Nothing is typed by hand.
2. Re-sync (above) from the protocol commit that holds them. The registry generator copies each version's integration
   fields and omits custody and operations addresses; it sets `deployment.status` to `deployed` and validates against
   `registry/registry.schema.json` before writing.
3. `npm run check`, then release a minor version noting the new factory version or ingress deployment.

No document, example or test contains a MOONA contract address (`docs/10` names the mainnet test tokens and their transactions
only as examples), so nothing else changes. Examples read the registry and, for a chain with no deployment, stop with
`registry not populated for chain <id>`.

## What is deliberately not here

No SDK and no package for publication: see [docs/09-no-public-api.md](docs/09-no-public-api.md). The license is MIT
([LICENSE](LICENSE)); `package.json` stays `private` so the repository cannot be published to npm by accident.
