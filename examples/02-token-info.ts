/**
 * Token information: on-chain reads for one launch, and its metadata document checked against the hash the chain holds.
 *
 *   npm run example:token -- <curve address> [--gateway https://<your ipfs gateway>]
 *
 * Reads: `MoonaFactory.launchOf(curve)` (identifies the version and proves the launch exists), the token's ERC-20 fields,
 * the curve's state, and `MetadataAnchored` (the `ipfs://` URI and the keccak-256 of the exact document bytes).
 * MOONA publishes no gateway for integrators: pass your own with --gateway, or only the URI and hash are shown.
 */
import { getAbiItem, keccak256, type Address, type Hex, type PublicClient } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { metadataGatewayResourceUrl, parseCanonicalTokenMetadata, TOKEN_METADATA_MAX_BYTES, type CanonicalTokenMetadata } from '../vendor/core/metadata.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { getLogsPaged, settledBlock } from './_shared/logs.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireVersions, type MoonaVersion } from './_shared/registry.ts';
import { decodeEventLog } from 'viem';

export interface MetadataCheck {
  /** keccak-256 of the fetched bytes equals the hash anchored on chain. */
  readonly hashMatches: boolean;
  /** The document parsed under the V1 rules (exact key set, ipfs image, https links); null when it does not. */
  readonly document: CanonicalTokenMetadata | null;
}

/** The integrity rule: the chain commits to the exact bytes, so check the hash on the bytes before parsing them. */
export function checkMetadata(bytes: Uint8Array, anchoredHash: Hex): MetadataCheck {
  if (bytes.length > TOKEN_METADATA_MAX_BYTES) return { hashMatches: false, document: null };
  const hashMatches = keccak256(bytes).toLowerCase() === anchoredHash.toLowerCase();
  if (!hashMatches) return { hashMatches, document: null };
  try {
    return { hashMatches, document: parseCanonicalTokenMetadata(JSON.parse(new TextDecoder().decode(bytes))) };
  } catch {
    return { hashMatches, document: null };
  }
}

async function findVersion(client: PublicClient, versions: readonly MoonaVersion[], curve: Address): Promise<MoonaVersion | null> {
  for (const version of versions) {
    const launch = await client.readContract({ address: version.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] });
    if (launch.exists) return version;
  }
  return null;
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const curve = positional[0] as Address | undefined;
  if (!curve) throw new Error('usage: 02-token-info.ts <curve address> [--gateway <url>]');
  const registry = loadRegistry(MARKET_CHAIN_ID);
  const versions = requireVersions(registry);
  const client = createClient(registry);
  await assertChain(client, registry);

  const version = await findVersion(client, versions, curve);
  if (!version) throw new Error(`${curve} is not a launch of any registered factory version`);
  const launch = await client.readContract({ address: version.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] });
  const token = launch.token;
  const read = <T extends 'name' | 'symbol' | 'decimals' | 'totalSupply' | 'creatorVault' | 'graduated'>(functionName: T) =>
    client.readContract({ address: token, abi: moonaTokenAbi, functionName });
  const curveRead = <T extends 'graduated' | 'publicTradingOpen' | 'trackedQuote' | 'baseFeeBps' | 'creatorTaxBps' | 'launchedAt'>(functionName: T) =>
    client.readContract({ address: curve, abi: moonaCurveAbi, functionName });
  const [name, symbol, decimals, totalSupply, creatorVault, graduated, publicTradingOpen, trackedQuote, baseFeeBps, creatorTaxBps, launchedAt] = await Promise.all([
    read('name'), read('symbol'), read('decimals'), read('totalSupply'), read('creatorVault'), curveRead('graduated'),
    curveRead('publicTradingOpen'), curveRead('trackedQuote'), curveRead('baseFeeBps'), curveRead('creatorTaxBps'), curveRead('launchedAt'),
  ]);

  const anchoredEvent = getAbiItem({ abi: moonaFactoryAbi, name: 'MetadataAnchored' });
  const toBlock = settledBlock(await client.getBlockNumber(), registry.finality.reorgDepthBlocks);
  const anchoredLogs = await getLogsPaged(client, registry.chainId, {
    address: version.factory, event: anchoredEvent, args: { curve }, fromBlock: BigInt(version.deploymentBlock), toBlock, maxRange: registry.getLogsMaxRange,
  });
  const anchored = anchoredLogs[0] ? decodeEventLog({ abi: moonaFactoryAbi, eventName: 'MetadataAnchored', data: anchoredLogs[0].data, topics: anchoredLogs[0].topics }).args : null;

  let metadata: MetadataCheck | 'no gateway given' | 'not anchored' = anchored ? 'no gateway given' : 'not anchored';
  const gateway = flags.get('gateway');
  if (anchored && gateway) {
    const url = metadataGatewayResourceUrl(gateway, anchored.metadataURI);
    if (!url) throw new Error('the anchored URI is not a canonical ipfs CIDv1, or the gateway is not an http(s) URL');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`gateway answered ${response.status}`);
    metadata = checkMetadata(new Uint8Array(await response.arrayBuffer()), anchored.metadataHash);
  }
  console.log(json({
    version: version.id, curve, token, creator: launch.creator, name, symbol, decimals, totalSupply, creatorVault, graduated, publicTradingOpen,
    trackedQuote, baseFeeBps, creatorTaxBps, launchedAt, metadataURI: anchored?.metadataURI ?? null, metadataHash: anchored?.metadataHash ?? null, metadata,
  }));
}

runMain(import.meta.url, main);
