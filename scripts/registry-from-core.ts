/**
 * The deployment registry as this repository publishes it, derived from one chain file of the core's
 * packages/config/chains. Pure: no file access. Which fields are published is decided here and nowhere else.
 *
 * Left out on purpose: the launch guardian and the protocol fee recipients (custody addresses, not needed to trade or
 * index; read the recipients from the contracts), the launch deployers, deployment-tooling addresses, qualification
 * flags, and notes that describe the core's operations.
 */
/** Core chain-file `contracts` keys published as third-party addresses. Deployment tooling (CREATE2 proxy) is left out. */
const EXTERNAL_KEYS = ['poolManager', 'universalRouter', 'v4Quoter', 'stateView', 'permit2', 'multicall3', 'acrossSpokePool'] as const;
/** Only public endpoints run by the chains' own teams are republished (host suffixes); third-party aggregators are not. */
const PUBLISHED_RPC_HOST_SUFFIXES = ['chain.robinhood.com', 'base.org'] as const;
const VERSION_ADDRESS_KEYS = ['factory', 'versionConfig', 'graduator', 'hook', 'locker', 'feeEscrow', 'collector', 'creatorVaultImpl', 'intentRouter', 'rhReceiver', 'rhAuth', 'intentAnchor'] as const;
const INGRESS_ADDRESS_KEYS = ['ingress', 'fundingAdapter', 'sourceAsset', 'intentAnchor'] as const;

export const fail = (message: string): never => {
  throw new Error(message);
};

export type Json = Record<string, unknown>;
const asRecord = (value: unknown, what: string): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : fail(`${what} is not an object`));

function pick(source: Json, keys: readonly string[]): Json {
  const out: Json = {};
  for (const key of keys) if (source[key] !== undefined && source[key] !== null) out[key] = source[key];
  return out;
}

function hashesFor(entry: Json, keys: readonly string[]): Json {
  const qualification = entry.qualification === undefined ? entry : asRecord(entry.qualification, 'qualification');
  const hashes = asRecord(qualification.runtimeCodeHashes, 'runtimeCodeHashes');
  return pick(hashes, keys);
}

export function registryFor(chain: Json, chainFile: string): Json {
  const chainId = chain.chainId as number;
  const role = chain.role as string;
  const finality = asRecord(chain.finality, 'finality');
  const rpc = asRecord(asRecord(chain.rpc, 'rpc').public, 'rpc.public');
  const explorer = asRecord(chain.explorer, 'explorer');
  const contracts = asRecord(chain.contracts, 'contracts');
  const external: Json = {};
  for (const key of EXTERNAL_KEYS) {
    if (typeof contracts[key] === 'string') external[key] = { address: contracts[key], source: `core:${chainFile}#contracts.${key}` };
  }
  const deployment: Json =
    role === 'market'
      ? { versions: (chain.versions as Json[]).map((version) => versionEntry(version)) }
      : { ingressDeployments: ((chain.ingressDeployments ?? []) as Json[]).map((entry) => ingressEntry(entry)) };
  const list = (deployment.versions ?? deployment.ingressDeployments) as unknown[];
  return {
    $schema: './registry.schema.json',
    schemaVersion: 1,
    chainId,
    role,
    name: chain.name,
    nativeSymbol: chain.nativeSymbol,
    blockTimeMs: chain.blockTimeMs,
    finality: { reorgDepthBlocks: finality.reorgDepthBlocks, hasSafeFinalizedTags: finality.hasSafeFinalizedTags },
    getLogsMaxRange: chain.getLogsMaxRange,
    rpcPublicHttp: (rpc.http as string[]).filter((url) => PUBLISHED_RPC_HOST_SUFFIXES.some((suffix) => new URL(url).hostname.endsWith(suffix))),
    explorer: explorer.base,
    external,
    deployment: { status: list.length === 0 ? 'not-deployed' : 'deployed', ...deployment },
  };
}

function versionEntry(version: Json): Json {
  const entry = pick(version, ['id', 'status', 'deploymentBlock', ...VERSION_ADDRESS_KEYS, 'metadataURI', 'creationFee', 'creationFeeWei']);
  entry.runtimeCodeHashes = hashesFor(version, VERSION_ADDRESS_KEYS);
  return entry;
}

function ingressEntry(deployment: Json): Json {
  const entry = pick(deployment, ['id', 'status', 'deploymentBlock', 'marketChainId', 'marketVersionId', ...INGRESS_ADDRESS_KEYS, 'maximumTransportCostWei', 'maximumSellBridgeFeeBps']);
  const delegates = (deployment.approvedSellDelegates ?? []) as Json[];
  entry.approvedSellDelegates = delegates.map((delegate) => delegate.address);
  entry.runtimeCodeHashes = hashesFor(deployment, INGRESS_ADDRESS_KEYS);
  return entry;
}

