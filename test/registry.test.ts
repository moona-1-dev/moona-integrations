import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadRegistrySchema, validateRegistry } from '../scripts/registry-schema.ts';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, RegistryNotPopulatedError, requireIngress, requireVersions } from '../examples/_shared/registry.ts';
import { notDeployedRegistry, notDeployedRegistryDir } from './helpers.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = loadRegistrySchema();
const readRaw = (chainId: number) => JSON.parse(fs.readFileSync(path.join(ROOT, 'registry', `${chainId}.json`), 'utf8')) as Record<string, unknown> & { deployment: Record<string, unknown> };

// Structure-only placeholders: these tests check what the schema accepts, not any deployment.
const A = '0x0000000000000000000000000000000000000000';
const H = `0x${'00'.repeat(32)}`;
const version = { id: 'placeholder', status: 'active', deploymentBlock: 0, factory: A, versionConfig: A, graduator: A, hook: A, locker: A, feeEscrow: A, collector: A, creatorVaultImpl: A, runtimeCodeHashes: { factory: H } };
const ingress = { id: 'placeholder', status: 'active', deploymentBlock: 0, marketChainId: 4663, marketVersionId: 'placeholder', ingress: A, fundingAdapter: A, sourceAsset: A, maximumTransportCostWei: '0', maximumSellBridgeFeeBps: 0, approvedSellDelegates: [], runtimeCodeHashes: { ingress: H } };

test('both shipped registry files conform to the schema', () => {
  for (const chainId of [MARKET_CHAIN_ID, INGRESS_CHAIN_ID]) assert.deepEqual(validateRegistry(schema, readRaw(chainId)), [], `registry/${chainId}.json`);
});

test('both chains are deployed: version v1 on Robinhood Chain, its Base ingress v1-base-ingress, both active', () => {
  const market = loadRegistry(MARKET_CHAIN_ID);
  const ingress = loadRegistry(INGRESS_CHAIN_ID);
  assert.equal(market.deployment.status, 'deployed');
  assert.equal(ingress.deployment.status, 'deployed');
  assert.deepEqual(market.deployment.versions?.map((v) => [v.id, v.status]), [['v1', 'active']]);
  assert.deepEqual(ingress.deployment.ingressDeployments?.map((d) => [d.id, d.status, d.marketChainId, d.marketVersionId]), [['v1-base-ingress', 'active', 4663, 'v1']]);
});

test('a populated entry is accepted once the status says deployed, so filling the registry needs no schema change', () => {
  const market = readRaw(MARKET_CHAIN_ID);
  assert.deepEqual(validateRegistry(schema, { ...market, deployment: { status: 'deployed', versions: [version] } }), []);
  const base = readRaw(INGRESS_CHAIN_ID);
  assert.deepEqual(validateRegistry(schema, { ...base, deployment: { status: 'deployed', ingressDeployments: [ingress] } }), []);
});

test('the schema refuses an entry under not-deployed, and an empty list under deployed', () => {
  const market = readRaw(MARKET_CHAIN_ID);
  assert.notEqual(validateRegistry(schema, { ...market, deployment: { status: 'not-deployed', versions: [version] } }).length, 0);
  assert.notEqual(validateRegistry(schema, { ...market, deployment: { status: 'deployed', versions: [] } }).length, 0);
});

test('an ingress chain never carries versions, and a market chain never carries ingress deployments', () => {
  const base = readRaw(INGRESS_CHAIN_ID);
  assert.notEqual(validateRegistry(schema, { ...base, deployment: { status: 'deployed', versions: [version], ingressDeployments: [ingress] } }).length, 0);
  const market = readRaw(MARKET_CHAIN_ID);
  assert.notEqual(validateRegistry(schema, { ...market, deployment: { status: 'deployed', versions: [version], ingressDeployments: [ingress] } }).length, 0);
});

test('a malformed address or an unknown field is refused', () => {
  const market = readRaw(MARKET_CHAIN_ID);
  assert.notEqual(validateRegistry(schema, { ...market, deployment: { status: 'deployed', versions: [{ ...version, factory: '0x1234' }] } }).length, 0);
  assert.notEqual(validateRegistry(schema, { ...market, deployment: { status: 'deployed', versions: [{ ...version, launchGuardian: A }] } }).length, 0);
});

test('requireVersions and requireIngress stop with the registry-not-populated message', () => {
  assert.throws(() => requireVersions(notDeployedRegistry(MARKET_CHAIN_ID)), (error: unknown) => error instanceof RegistryNotPopulatedError && /registry not populated for chain 4663/.test(error.message));
  assert.throws(() => requireIngress(notDeployedRegistry(INGRESS_CHAIN_ID)), (error: unknown) => error instanceof RegistryNotPopulatedError && /registry not populated for chain 8453/.test(error.message));
});

/** Every example that needs a deployment must fail clearly, from its own command line, on a chain whose registry lists none. */
const COMMANDS: readonly { file: string; args: string[]; chain: number }[] = [
  { file: '01-discover-launches.ts', args: [], chain: 4663 },
  { file: '02-token-info.ts', args: [A], chain: 4663 },
  { file: '03-quote-and-build.ts', args: ['buy', A, '1'], chain: 4663 },
  { file: '04-index-trades.ts', args: [A], chain: 4663 },
  { file: '05-market-metrics.ts', args: ['snapshot', A], chain: 4663 },
  { file: '06-track-cross-chain.ts', args: [H], chain: 8453 },
];
const NOT_DEPLOYED_DIR = notDeployedRegistryDir();
for (const command of COMMANDS) {
  test(`examples/${command.file} fails clearly while chain ${command.chain} is not deployed`, () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'examples', command.file), ...command.args],
      { encoding: 'utf8', cwd: ROOT, env: { ...process.env, MOONA_INTEGRATIONS_REGISTRY_DIR: NOT_DEPLOYED_DIR } });
    assert.equal(run.status, 1);
    assert.match(run.stderr, new RegExp(`registry not populated for chain ${command.chain}`));
  });
}
