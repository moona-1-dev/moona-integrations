/**
 * Discover launches: every `MoonaFactory.Launched` of every registered version, joined with `MetadataAnchored`.
 *
 *   npm run example:discover -- [--from-block N] [--to-block N]
 *
 * Identity. A launch is identified by its curve address (the factory's own key: `launchOf(curve)`); the token address is
 * the one an app shows. A log is identified by `${chainId}-${txHash}-${logIndex}`. Both are applied here, so a re-read of an
 * overlapping range, a retried page or a reorg re-read cannot list a launch twice.
 *
 * Needs a populated registry/4663.json: with none it stops with "registry not populated for chain 4663".
 */
import { decodeEventLog, getAbiItem, type Address, type Hex, type Log } from 'viem';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { getLogsPaged, logKey, settledBlock } from './_shared/logs.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireVersions, versionByFactory, type MoonaVersion } from './_shared/registry.ts';

export interface LaunchRecord {
  /** `${chainId}-${txHash}-${logIndex}` of the `Launched` log. */
  readonly key: string;
  readonly chainId: number;
  /** The registry version whose factory emitted the launch; null when the emitting factory is not registered. */
  readonly versionId: string | null;
  readonly factory: Address;
  readonly curve: Address;
  readonly token: Address;
  readonly creator: Address;
  readonly versionConfig: Address;
  /** The zero address when the launch has no Creator Buy. */
  readonly creatorVault: Address;
  readonly creatorTaxBps: bigint;
  readonly creatorAllocationBps: bigint;
  readonly creatorAllocationTokens: bigint;
  readonly creatorAllocationGrossQuote: bigint;
  readonly creatorAllocationNetQuote: bigint;
  readonly vestingStart: bigint;
  readonly vestingEnd: bigint;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
  readonly logIndex: number;
  /** From `MetadataAnchored`, which follows `Launched` in the same transaction; null for launches without a URI. */
  readonly metadataURI: string | null;
  readonly metadataHash: Hex | null;
}

export const launchedEvent = getAbiItem({ abi: moonaFactoryAbi, name: 'Launched' });
export const metadataAnchoredEvent = getAbiItem({ abi: moonaFactoryAbi, name: 'MetadataAnchored' });

export function decodeLaunch(chainId: number, log: Log, versions: readonly MoonaVersion[]): LaunchRecord {
  const decoded = decodeEventLog({ abi: moonaFactoryAbi, eventName: 'Launched', data: log.data, topics: log.topics });
  const a = decoded.args;
  if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) throw new Error('pending log');
  return {
    key: logKey(chainId, log),
    chainId,
    versionId: versionByFactory(versions, log.address)?.id ?? null,
    factory: log.address,
    curve: a.curve,
    token: a.token,
    creator: a.creator,
    versionConfig: a.versionConfig,
    creatorVault: a.creatorVault,
    creatorTaxBps: a.creatorTaxBps,
    creatorAllocationBps: a.creatorAllocationBps,
    creatorAllocationTokens: a.creatorAllocationTokens,
    creatorAllocationGrossQuote: a.creatorAllocationGrossQuote,
    creatorAllocationNetQuote: a.creatorAllocationNetQuote,
    vestingStart: a.vestingStart,
    vestingEnd: a.vestingEnd,
    blockNumber: log.blockNumber,
    transactionHash: log.transactionHash,
    logIndex: log.logIndex,
    metadataURI: null,
    metadataHash: null,
  };
}

/** Joins `MetadataAnchored` logs onto launches by curve. The first anchoring of a curve wins; a launch is anchored once. */
export function attachMetadata(launches: readonly LaunchRecord[], anchoredLogs: readonly Log[]): LaunchRecord[] {
  const byCurve = new Map<string, { uri: string; hash: Hex }>();
  for (const log of anchoredLogs) {
    const { args } = decodeEventLog({ abi: moonaFactoryAbi, eventName: 'MetadataAnchored', data: log.data, topics: log.topics });
    const curve = args.curve.toLowerCase();
    if (!byCurve.has(curve)) byCurve.set(curve, { uri: args.metadataURI, hash: args.metadataHash });
  }
  return launches.map((launch) => {
    const anchored = byCurve.get(launch.curve.toLowerCase());
    return anchored ? { ...launch, metadataURI: anchored.uri, metadataHash: anchored.hash } : launch;
  });
}

/** One entry per curve, however many times its `Launched` log was delivered. */
export function uniqueByCurve(launches: readonly LaunchRecord[]): LaunchRecord[] {
  const seen = new Map<string, LaunchRecord>();
  for (const launch of launches) if (!seen.has(launch.curve.toLowerCase())) seen.set(launch.curve.toLowerCase(), launch);
  return [...seen.values()];
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const registry = loadRegistry(MARKET_CHAIN_ID);
  const versions = requireVersions(registry);
  const client = createClient(registry);
  await assertChain(client, registry);

  const toBlock = flags.has('to-block') ? BigInt(flags.get('to-block') ?? '0') : settledBlock(await client.getBlockNumber(), registry.finality.reorgDepthBlocks);
  const launches: LaunchRecord[] = [];
  for (const version of versions) {
    const fromBlock = flags.has('from-block') ? BigInt(flags.get('from-block') ?? '0') : BigInt(version.deploymentBlock);
    const query = { address: version.factory, fromBlock, toBlock, maxRange: registry.getLogsMaxRange };
    const launched = await getLogsPaged(client, registry.chainId, { ...query, event: launchedEvent });
    const anchored = await getLogsPaged(client, registry.chainId, { ...query, event: metadataAnchoredEvent });
    launches.push(...attachMetadata(launched.map((log) => decodeLaunch(registry.chainId, log, versions)), anchored));
  }
  const unique = uniqueByCurve(launches);
  console.log(json({ chainId: registry.chainId, toBlock, count: unique.length, launches: unique }));
}

runMain(import.meta.url, main);
