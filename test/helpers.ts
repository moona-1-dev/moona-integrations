/** Test support: build logs the way a node returns them, from an ABI event and its arguments. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, type ChainRegistry } from '../examples/_shared/registry.ts';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi, type AbiEvent, type Address, type Hex, type Log } from 'viem';

export interface LogMeta {
  readonly address: Address;
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly transactionHash: Hex;
}

/** Structure only: the block hash and transaction index carry no meaning in these tests. */
const NO_HASH: Hex = `0x${'00'.repeat(32)}`;

export function makeLog(abi: Abi, eventName: string, args: Record<string, unknown>, meta: LogMeta): Log {
  const item = getAbiItem({ abi, name: eventName }) as AbiEvent;
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const data = item.inputs.filter((input) => !input.indexed);
  return {
    address: meta.address,
    blockHash: NO_HASH,
    blockNumber: meta.blockNumber,
    data: encodeAbiParameters(data, data.map((input) => args[input.name ?? ''])),
    logIndex: meta.logIndex,
    removed: false,
    topics: topics as [Hex, ...Hex[]],
    transactionHash: meta.transactionHash,
    transactionIndex: 0,
  } as Log;
}

/** A full 32-byte transaction hash from one repeated byte. */
export const txHash = (byte: string): Hex => `0x${byte.repeat(32)}`;

/**
 * A chain that lists no deployment: the shipped registry file of `chainId` with its `deployment` emptied. The examples must
 * stop clearly on such a chain (for example a future ingress chain before its deployment), whatever the shipped files hold.
 */
export function notDeployedRegistry(chainId: number): ChainRegistry {
  const registry = loadRegistry(chainId);
  const list = registry.role === 'market' ? { versions: [] } : { ingressDeployments: [] };
  return { ...registry, deployment: { status: 'not-deployed', ...list } };
}

/** A registry directory holding both chains with no deployment, for running the examples from their own command line. */
export function notDeployedRegistryDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moona-registry-not-deployed-'));
  for (const chainId of [MARKET_CHAIN_ID, INGRESS_CHAIN_ID]) {
    fs.writeFileSync(path.join(dir, `${chainId}.json`), `${JSON.stringify(notDeployedRegistry(chainId), null, 2)}\n`);
  }
  return dir;
}
