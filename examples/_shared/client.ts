/**
 * A read-only viem client for a registry chain. The RPC comes from MOONA_RPC_<chainId> (bring your own: the endpoints
 * in the registry are the chain teams' public ones, rate limited and not for indexing), else the registry's first public one.
 */
import { createPublicClient, defineChain, http, type PublicClient } from 'viem';
import type { ChainRegistry } from './registry.ts';

export function rpcUrlFor(registry: ChainRegistry): string {
  const fromEnv = process.env[`MOONA_RPC_${registry.chainId}`];
  const url = fromEnv ?? registry.rpcPublicHttp[0];
  if (!url) throw new Error(`no RPC for chain ${registry.chainId}: set MOONA_RPC_${registry.chainId}`);
  return url;
}

export function createClient(registry: ChainRegistry): PublicClient {
  const url = rpcUrlFor(registry);
  const chain = defineChain({
    id: registry.chainId,
    name: registry.name,
    nativeCurrency: { name: registry.nativeSymbol, symbol: registry.nativeSymbol, decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  return createPublicClient({ chain, transport: http(url) });
}

/** Stops when the endpoint serves another chain than the registry file describes. */
export async function assertChain(client: PublicClient, registry: ChainRegistry): Promise<void> {
  const actual = await client.getChainId();
  if (actual !== registry.chainId) throw new Error(`RPC serves chain ${actual}, registry/${registry.chainId}.json describes ${registry.chainId}`);
}
