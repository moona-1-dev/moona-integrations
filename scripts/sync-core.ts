/**
 * Re-sync every file this repository copies from the MOONA core repository, and record where each came from.
 *
 *   npm run sync:core -- --core <path to a core checkout> [--contracts-out <dir>] [--check]
 *
 * Inputs (read only; nothing is ever written to the core checkout):
 *   --core            a core git checkout. HEAD must be a clean tree: the commit it names is what the manifest records.
 *   --contracts-out   the Foundry output directory of that same commit (default <core>/packages/contracts/out).
 *                     Build it with `forge build` in the core checkout, or in a copy of it if the checkout must stay untouched.
 *   --check           write nothing; fail when any file in this repository differs from what the sync would write.
 *
 * What it writes:
 *   abis/<Contract>.json, abis/<Contract>.ts, abis/index.json, abis/events.json
 *       The core's own public ABI set. The SELECTION of contracts is not made here: it is PUBLIC_CONTRACTS of the core's
 *       scripts/export-public-abis.mjs, imported from the checkout, and its checks (every documented signature present, the
 *       core's generated ABI package equal to the compiled one) must pass before anything is written.
 *   vendor/core/*
 *       Pure helper modules of the core, copied from the git blob at HEAD (never from the working tree, whose
 *       line endings differ by platform). VENDORED lists them. TypeScript files go through the public-comments
 *       transformation (scripts/comment-rewrites.ts): only comments change, proven by scripts/comment-guard.ts, and the
 *       manifest records the blob's sha256, the written file's sha256 and the sha256 of the comment-free text.
 *   registry/<chainId>.json
 *       The deployment registry, generated from the core's packages/config/chains/<chainId>.json and checked against
 *       registry/registry.schema.json before it is written. Deployment-dependent data enters this repository only here.
 *   provenance/manifest.json
 *       The core commit and the sha256 of every file above.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toEventSelector, type Abi, type AbiEvent, type AbiParameter } from 'viem';
import { codeSha256 } from './comment-guard.ts';
import { COMMENT_REWRITE_ID, publicComments } from './comment-rewrites.ts';
import { registryFor, type Json } from './registry-from-core.ts';
import { loadRegistrySchema, validateRegistry } from './registry-schema.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Pure modules copied from the core. `vendor/core/<basename>`; imports are mapped in tsconfig.json `paths`. The code is the core's,
 * byte for byte; TypeScript files have their COMMENTS rewritten by the public-comments transformation (comment-rewrites.ts),
 * which is proven comment-only (comment-guard.ts).
 */
const VENDORED = [
  { source: 'packages/chain/src/v4-swap.ts', why: 'PoolManager Swap event, orientation, fee pairing of the ETH-fee hook' },
  { source: 'packages/chain/src/v4-pool.ts', why: 'pool key, pool id, hook fee rule' },
  { source: 'packages/chain/src/pool-price.ts', why: 'pool price orientation, market price selection' },
  { source: 'packages/chain/src/locked-liquidity.ts', why: 'composition of the locked position' },
  { source: 'packages/chain/src/metadata.ts', why: 'token metadata document and ipfs URI rules' },
  { source: 'apps/indexer/src/price.ts', why: 'candle price basis for curve fills' },
  { source: 'apps/indexer/src/settlement.ts', why: 'cross-chain request status from recorded facts' },
  { source: 'packages/abis/src/MoonaAcrossV3Adapter.ts', why: 'layout of Requested.ticket; the core keeps this ABI out of its public set' },
  { source: 'apps/xchain/src/chain/codec.ts', why: 'request commitment, Across deposit message and LayerZero authorisation encodings of a Base CREATE or BUY: the messaging fee and the Across fee are quoted for them' },
  { source: 'packages/contracts/test/vectors/curve-math.json', why: 'core curve-math test vectors (fixtures for the offline tests)' },
  { source: 'apps/indexer/test/real-graduation.ts', why: 'a graduation recorded from a fork trace (fixture for the offline tests)' },
] as const;

/**
 * Core files whose values are transcribed by hand into fixtures/ because they cannot be copied whole. The manifest records
 * the blob sha256 of each, so a change in the core shows up in `--check` and the transcription is re-read.
 */
const REFERENCED = [
  { source: 'apps/indexer/test/integration/trade-fee.test.ts', why: 'post-graduation Swap and TradeFeeCharged figures (fixtures/core-test-data.ts)' },
  { source: 'apps/indexer/test/integration/guard-window.test.ts', why: 'guard burn figures from a fork trace (fixtures/core-test-data.ts)' },
  { source: 'apps/indexer/test/integration/launch-fixture.ts', why: 'launch identity used by the core harness (fixtures/core-test-data.ts)' },
  { source: 'apps/indexer/src/settlement.test.ts', why: 'request scenario: principal 1,000 wei, deposit input 1,004 (fixtures/core-test-data.ts)' },
  { source: 'apps/xchain/src/chain/codec.test.ts', why: 'the golden commitment, message and authorisation vectors, restated in TypeScript (fixtures/core-test-data.ts)' },
  { source: 'packages/contracts/test/unit/XchainCodecVector.t.sol', why: 'the Solidity side of the golden vectors, asserted against the contract library itself (fixtures/core-test-data.ts)' },
  { source: 'apps/xchain/src/provider/ingress-plan.test.ts', why: 'a canonical ipfs CIDv1 URI used by core tests (fixtures/core-test-data.ts)' },
] as const;

/** Where an integrator finds each contract's address. The only hand-written mapping in the ABI index. */
const ADDRESS_SOURCE: Readonly<Record<string, string>> = {
  MoonaFactory: 'registry: versions[].factory',
  MoonaCurve: 'event: MoonaFactory.Launched.curve',
  MoonaToken: 'event: MoonaFactory.Launched.token',
  MoonaCreatorVault: 'event: MoonaFactory.Launched.creatorVault',
  MoonaGraduator: 'registry: versions[].graduator',
  MoonaHook: 'registry: versions[].hook',
  MoonaLocker: 'registry: versions[].locker',
  MoonaCollector: 'registry: versions[].collector',
  MoonaFeeEscrow: 'registry: versions[].feeEscrow',
  MoonaVersionConfig: 'registry: versions[].versionConfig',
  MoonaIntentRouter: 'registry: versions[].intentRouter',
  MoonaRHReceiver: 'registry: versions[].rhReceiver',
  MoonaBaseIngress: 'registry: ingressDeployments[].ingress',
  MoonaIntentAnchor: 'registry: ingressDeployments[].intentAnchor',
  MoonaRefundEscrow: 'event: MoonaBaseIngress.Requested.refundEscrow',
};

interface PublicContract { name: string; chainId: number; scope: string; source: string }
interface AbiEntry extends PublicContract { abi: Abi; json: string; sha256: string }
interface CoreExport {
  PUBLIC_CONTRACTS: readonly PublicContract[];
  canonicalType(param: AbiParameter): string;
  buildSet(options: { outDir: string; abisDir: string }): { entries: AbiEntry[]; index: { compiler: string | null }; problems: string[] };
}

interface Planned { path: string; content: string | Buffer; kind: string; source: string; sourceSha256?: string; transform?: string; codeSha256?: string }

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const fail = (message: string): never => {
  throw new Error(message);
};

function parseArgs(argv: readonly string[]): { core: string; contractsOut: string | null; check: boolean } {
  const value = (flag: string) => {
    const at = argv.indexOf(flag);
    if (at < 0) return null;
    return argv[at + 1] ?? fail(`${flag} needs a value`);
  };
  const core = value('--core') ?? fail('--core <path to a core checkout> is required');
  return { core: path.resolve(core), contractsOut: value('--contracts-out'), check: argv.includes('--check') };
}

function git(core: string, args: readonly string[]): Buffer {
  return execFileSync('git', ['-C', core, ...args], { maxBuffer: 64 * 1024 * 1024 });
}

function lowerFirst(name: string) {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function eventSignature(core: CoreExport, event: AbiEvent): string {
  return `${event.name}(${event.inputs.map((input) => core.canonicalType(input)).join(',')})`;
}

function planAbis(core: CoreExport, entries: readonly AbiEntry[], compiler: string | null): Planned[] {
  const planned: Planned[] = [];
  const events: unknown[] = [];
  for (const entry of entries) {
    planned.push({ path: `abis/${entry.name}.json`, content: entry.json, kind: 'abi-json', source: `compiled ${entry.source}`, sourceSha256: entry.sha256 });
    planned.push({
      path: `abis/${entry.name}.ts`,
      content: `// GENERATED by scripts/sync-core.ts from abis/${entry.name}.json. Do not edit.\nexport const ${lowerFirst(entry.name)}Abi = ${JSON.stringify(entry.abi, null, 2)} as const;\n`,
      kind: 'abi-ts',
      source: `abis/${entry.name}.json`,
    });
    for (const item of entry.abi) {
      if (item.type !== 'event') continue;
      events.push({
        contract: entry.name,
        chainId: entry.chainId,
        name: item.name,
        signature: eventSignature(core, item),
        topic0: toEventSelector(item),
        anonymous: item.anonymous ?? false,
        inputs: item.inputs.map((input) => ({ name: input.name ?? '', type: core.canonicalType(input), indexed: Boolean('indexed' in input && input.indexed) })),
      });
    }
  }
  planned.push({
    path: 'abis/events.json',
    content: `${JSON.stringify({ format: 'moona-events/1', note: 'Every event of every ABI in this folder. topic0 is keccak-256 of the signature. Generated.', events }, null, 2)}\n`,
    kind: 'events',
    source: 'abis/*.json',
  });
  const index = {
    format: 'moona-abi-index/1',
    compiler,
    note: 'ABIs are copies of the core compiler output. They carry no addresses: see address for where each comes from.',
    contracts: entries.map((entry) => ({
      name: entry.name,
      chainId: entry.chainId,
      scope: entry.scope,
      source: entry.source,
      abi: `${entry.name}.json`,
      sha256: entry.sha256,
      address: ADDRESS_SOURCE[entry.name] ?? fail(`no address source for ${entry.name}`),
    })),
  };
  planned.push({ path: 'abis/index.json', content: `${JSON.stringify(index, null, 2)}\n`, kind: 'abi-index', source: 'core PUBLIC_CONTRACTS' });
  return planned;
}

function planVendor(core: string, commit: string): Planned[] {
  return VENDORED.map(({ source }) => {
    const blob = git(core, ['show', `${commit}:${source}`]);
    const path_ = `vendor/core/${path.basename(source)}`;
    if (!source.endsWith('.ts')) return { path: path_, content: blob, kind: 'vendor', source: `core:${source}`, sourceSha256: sha256(blob) };
    const before = blob.toString('utf8');
    const after = publicComments(source, before);
    // codeSha256 is the sha256 of the text with every comment removed; publicComments has proven it equal for both.
    return {
      path: path_,
      content: Buffer.from(after, 'utf8'),
      kind: after === before ? 'vendor' : 'vendor-public-comments',
      source: `core:${source}`,
      sourceSha256: sha256(blob),
      ...(after === before ? {} : { transform: COMMENT_REWRITE_ID }),
      codeSha256: codeSha256(before),
    };
  });
}

function planRegistry(core: string, commit: string, coreExport: CoreExport): Planned[] {
  const schema = loadRegistrySchema();
  const chainIds = [...new Set(coreExport.PUBLIC_CONTRACTS.map((contract) => contract.chainId))].sort((a, b) => a - b);
  return chainIds.map((chainId) => {
    const chainFile = `packages/config/chains/${chainId}.json`;
    const blob = git(core, ['show', `${commit}:${chainFile}`]);
    const registry = registryFor((JSON.parse(blob.toString('utf8')) as Json), chainFile);
    const problems = validateRegistry(schema, registry);
    if (problems.length) fail(`registry for chain ${chainId} does not match registry.schema.json:\n  ${problems.join('\n  ')}`);
    return { path: `registry/${chainId}.json`, content: `${JSON.stringify(registry, null, 2)}\n`, kind: 'registry', source: `core:${chainFile}`, sourceSha256: sha256(blob) };
  });
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const commit = git(args.core, ['rev-parse', 'HEAD']).toString('utf8').trim();
  const dirty = git(args.core, ['status', '--porcelain']).toString('utf8').trim();
  if (dirty) fail(`the core checkout has uncommitted changes; the manifest would not describe what was read:\n${dirty}`);

  const coreExport = (await import(pathToFileURL(path.join(args.core, 'scripts', 'export-public-abis.mjs')).href)) as CoreExport;
  const contractsOut = args.contractsOut ? path.resolve(args.contractsOut) : path.join(args.core, 'packages', 'contracts', 'out');
  const set = coreExport.buildSet({ outDir: contractsOut, abisDir: path.join(args.core, 'packages', 'abis', 'src') });
  if (set.problems.length) fail(`the core's public ABI checks refused the build:\n  ${set.problems.join('\n  ')}`);

  const planned = [...planAbis(coreExport, set.entries, set.index.compiler), ...planVendor(args.core, commit), ...planRegistry(args.core, commit, coreExport)];
  const manifest = {
    format: 'moona-integrations-provenance/1',
    coreCommit: commit,
    generator: 'scripts/sync-core.ts',
    compiler: set.index.compiler,
    references: REFERENCED.map(({ source, why }) => ({ source: `core:${source}`, sha256: sha256(git(args.core, ['show', `${commit}:${source}`])), why })),
    files: planned
      .map((file) => ({ path: file.path, kind: file.kind, sha256: sha256(file.content), source: file.source, ...(file.sourceSha256 ? { sourceSha256: file.sourceSha256 } : {}), ...(file.transform ? { transform: file.transform } : {}), ...(file.codeSha256 ? { codeSha256: file.codeSha256 } : {}) }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
  planned.push({ path: 'provenance/manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n`, kind: 'manifest', source: 'sync' });

  const differing = planned.filter((file) => {
    const target = path.join(ROOT, file.path);
    return !fs.existsSync(target) || !fs.readFileSync(target).equals(Buffer.from(file.content));
  });
  if (args.check) {
    if (differing.length) {
      console.error(`sync check FAILED against core ${commit}; differing files:\n  ${differing.map((file) => file.path).join('\n  ')}`);
      return 1;
    }
    console.log(`sync check OK: ${planned.length} files equal to what core ${commit} produces`);
    return 0;
  }
  for (const file of differing) {
    const target = path.join(ROOT, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
  console.log(`synced core ${commit}: ${planned.length} files, ${differing.length} changed`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
