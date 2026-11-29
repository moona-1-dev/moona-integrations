/** Validates every registry/<chainId>.json against registry/registry.schema.json, and cross-checks the pairing rules. */
import fs from 'node:fs';
import path from 'node:path';
import { loadRegistrySchema, REGISTRY_DIR, validateRegistry } from './registry-schema.ts';

interface Loose {
  chainId: number;
  role: string;
  deployment: { versions?: { id: string }[]; ingressDeployments?: { id: string; marketChainId: number; marketVersionId: string }[] };
}

const schema = loadRegistrySchema();
const files = fs.readdirSync(REGISTRY_DIR).filter((name) => /^\d+\.json$/.test(name));
const registries = new Map<number, Loose>();
let failures = 0;
const report = (message: string) => {
  failures += 1;
  console.error(`  - ${message}`);
};

for (const name of files) {
  const registry = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, name), 'utf8')) as Loose;
  const problems = validateRegistry(schema, registry);
  if (name !== `${registry.chainId}.json`) problems.push(`file name does not match chainId ${registry.chainId}`);
  if (problems.length) console.error(`${name}:`);
  for (const problem of problems) report(problem);
  registries.set(registry.chainId, registry);
}

// Ids are unique per chain, and every ingress deployment names a market version that exists.
for (const registry of registries.values()) {
  const ids = [...(registry.deployment.versions ?? []), ...(registry.deployment.ingressDeployments ?? [])].map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) report(`${registry.chainId}: duplicate deployment ids`);
  for (const ingress of registry.deployment.ingressDeployments ?? []) {
    const market = registries.get(ingress.marketChainId);
    if (!market?.deployment.versions?.some((version) => version.id === ingress.marketVersionId)) {
      report(`${registry.chainId}: ingress deployment ${ingress.id} names market version ${ingress.marketChainId}/${ingress.marketVersionId}, which the registry does not list`);
    }
  }
}

if (files.length === 0) report('no registry files found');
if (failures > 0) {
  console.error(`registry validation FAILED (${failures})`);
  process.exit(1);
}
const summary = [...registries.values()].map((registry) => `${registry.chainId}:${registry.role}`).join(', ');
console.log(`registry OK: ${files.length} files against registry.schema.json (${summary})`);
