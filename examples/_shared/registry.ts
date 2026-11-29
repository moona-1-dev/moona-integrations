/**
 * Reads registry/<chainId>.json. Every address, deployment block and version id the examples use comes through here;
 * no example types one. Until a chain is deployed the registry says so, and `requireVersions` / `requireIngress`
 * stop with a message naming the file and the field to fill.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Address, Hex } from 'viem';

export const MARKET_CHAIN_ID = 4663;
export const INGRESS_CHAIN_ID = 8453;

export interface ExternalContract {
  readonly address: Address;
  readonly source: string;
}

/** One MoonaFactory version (registry.schema.json `$defs.version`). */
export interface MoonaVersion {
  readonly id: string;
  readonly status: 'active' | 'closed' | 'superseded';
  readonly deploymentBlock: number;
  readonly factory: Address;
  readonly versionConfig: Address;
  readonly graduator: Address;
  readonly hook: Address;
  readonly locker: Address;
  readonly feeEscrow: Address;
  readonly collector: Address;
  readonly creatorVaultImpl: Address;
  readonly intentRouter?: Address;
  readonly rhReceiver?: Address;
  readonly rhAuth?: Address;
  readonly intentAnchor?: Address;
  readonly metadataURI?: boolean;
  readonly creationFee?: boolean;
  readonly creationFeeWei?: string;
  readonly runtimeCodeHashes: Readonly<Record<string, Hex>>;
}

/** One MoonaBaseIngress deployment (registry.schema.json `$defs.ingressDeployment`). */
export interface IngressDeployment {
  readonly id: string;
  readonly status: 'active' | 'closed' | 'superseded';
  readonly deploymentBlock: number;
  readonly marketChainId: number;
  readonly marketVersionId: string;
  readonly ingress: Address;
  readonly fundingAdapter: Address;
  readonly sourceAsset: Address;
  readonly intentAnchor?: Address;
  readonly maximumTransportCostWei: string;
  readonly maximumSellBridgeFeeBps: number;
  readonly approvedSellDelegates: readonly Address[];
  readonly runtimeCodeHashes: Readonly<Record<string, Hex>>;
}

export interface ChainRegistry {
  readonly chainId: number;
  readonly role: 'market' | 'ingress';
  readonly name: string;
  readonly nativeSymbol: string;
  readonly blockTimeMs: number;
  readonly finality: { readonly reorgDepthBlocks: number; readonly hasSafeFinalizedTags: boolean | null };
  readonly getLogsMaxRange: number;
  readonly rpcPublicHttp: readonly string[];
  readonly explorer: string;
  readonly external: Readonly<Partial<Record<'poolManager' | 'universalRouter' | 'v4Quoter' | 'stateView' | 'permit2' | 'multicall3' | 'acrossSpokePool', ExternalContract>>>;
  readonly deployment: {
    readonly status: 'not-deployed' | 'deployed';
    readonly versions?: readonly MoonaVersion[];
    readonly ingressDeployments?: readonly IngressDeployment[];
  };
}

export class RegistryNotPopulatedError extends Error {
  constructor(chainId: number, field: string) {
    super(`registry not populated for chain ${chainId}: registry/${chainId}.json deployment.${field} is empty (deployment.status is "not-deployed"). Nothing can be read or built until MOONA publishes its addresses there.`);
    this.name = 'RegistryNotPopulatedError';
  }
}

/**
 * This repository's `registry/`. `MOONA_INTEGRATIONS_REGISTRY_DIR` points the examples at another copy of it; the tests use
 * that to run them against a chain that lists no deployment.
 */
const REGISTRY_DIR = process.env.MOONA_INTEGRATIONS_REGISTRY_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'registry');

export function loadRegistry(chainId: number): ChainRegistry {
  const file = path.join(REGISTRY_DIR, `${chainId}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ChainRegistry;
}

/** Every version of the market chain, oldest first. Index all of them: an old version keeps trading. */
export function requireVersions(registry: ChainRegistry): readonly MoonaVersion[] {
  const versions = registry.deployment.versions ?? [];
  if (versions.length === 0) throw new RegistryNotPopulatedError(registry.chainId, 'versions');
  return versions;
}

export function requireIngress(registry: ChainRegistry): readonly IngressDeployment[] {
  const deployments = registry.deployment.ingressDeployments ?? [];
  if (deployments.length === 0) throw new RegistryNotPopulatedError(registry.chainId, 'ingressDeployments');
  return deployments;
}

export function requireExternal(registry: ChainRegistry, key: keyof ChainRegistry['external']): Address {
  const entry = registry.external[key];
  if (!entry) throw new Error(`registry/${registry.chainId}.json lists no external contract "${key}"`);
  return entry.address;
}

/** The version whose factory emitted a launch, matched by the emitting address. */
export function versionByFactory(versions: readonly MoonaVersion[], factory: Address): MoonaVersion | undefined {
  return versions.find((version) => version.factory.toLowerCase() === factory.toLowerCase());
}
