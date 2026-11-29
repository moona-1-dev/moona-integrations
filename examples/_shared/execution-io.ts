/**
 * The reads, the LayerZero fragment and the simulation that examples 10 to 13 share. Nothing here sends a transaction: the only
 * calls are `eth_call` (and `eth_estimateGas`, which is also a read) from the account you name.
 */
import { decodeErrorResult, decodeEventLog, encodeFunctionData, getAddress, isAddress, keccak256, concat, type Abi, type Address, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../../abis/MoonaBaseIngress.ts';
import { moonaIntentRouterAbi } from '../../abis/MoonaIntentRouter.ts';
import { moonaRefundEscrowAbi } from '../../abis/MoonaRefundEscrow.ts';
import { moonaRHReceiverAbi } from '../../abis/MoonaRHReceiver.ts';
import { moonaTokenAbi } from '../../abis/MoonaToken.ts';
import { AUTHORIZE, decodePacket, isCanonicalAuthMessage, type LzPacket } from '../../vendor/core/codec.ts';
import type { PreparedTx } from './ingress-cli.ts';
import type { ChainRegistry, MoonaVersion } from './registry.ts';

// ---------------------------------------------------------------------------------------------------------------------------
// LayerZero EndpointV2: the public interface fragment the protocol's own recovery uses.
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * Fragments of LayerZero's public `EndpointV2` interface. The protocol's own executor calls exactly `lzReceive` for recovery
 * (core `apps/xchain/src/chain/ports.viem.ts`, its `lz-receive` case), restricted by its send policy to a packet from the bound
 * ingress to the Robinhood Chain authorization adapter (`send-policy.ts`). The endpoint's source is not in the protocol repository:
 * treat everything this fragment implies about the endpoint as INFERRED from LayerZero's published interface and that recovery call.
 */
export const endpointV2Abi = [
  {
    type: 'function', name: 'lzReceive', stateMutability: 'payable',
    inputs: [
      { name: 'origin', type: 'tuple', components: [{ name: 'srcEid', type: 'uint32' }, { name: 'sender', type: 'bytes32' }, { name: 'nonce', type: 'uint64' }] },
      { name: 'receiver', type: 'address' }, { name: 'guid', type: 'bytes32' }, { name: 'message', type: 'bytes' }, { name: 'extraData', type: 'bytes' },
    ],
    outputs: [],
  },
  {
    type: 'function', name: 'inboundPayloadHash', stateMutability: 'view',
    inputs: [{ name: 'receiver', type: 'address' }, { name: 'srcEid', type: 'uint32' }, { name: 'sender', type: 'bytes32' }, { name: 'nonce', type: 'uint64' }],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  {
    type: 'event', name: 'PacketSent', anonymous: false,
    inputs: [{ name: 'encodedPayload', type: 'bytes', indexed: false }, { name: 'options', type: 'bytes', indexed: false }, { name: 'sendLibrary', type: 'address', indexed: false }],
  },
] as const;

/**
 * The `lzReceive` call that delivers a packet to the Robinhood Chain authorization adapter, as the protocol's executor builds it:
 * origin `(srcEid, sender, nonce)`, the adapter as receiver, the packet's guid and message, empty `extraData`, no value. Value zero
 * is enough for a request whose execution reward is zero: the adapter forwards `msg.value` to the receiver as execution budget, which
 * the request's own `executionBudget` bounds (INFERRED for a zero-value delivery: not exercised against a live endpoint).
 */
export function lzReceiveCall(endpoint: Address, rhAuth: Address, packet: LzPacket): PreparedTx {
  return {
    label: 'EndpointV2.lzReceive',
    to: endpoint,
    data: encodeFunctionData({
      abi: endpointV2Abi, functionName: 'lzReceive',
      args: [{ srcEid: packet.srcEid, sender: packet.sender, nonce: packet.nonce }, rhAuth, packet.guid, packet.message, '0x'],
    }),
    value: 0n,
  };
}

export function payloadHashOf(packet: LzPacket): Hex {
  return keccak256(concat([packet.guid, packet.message]));
}

/**
 * The authorization packets one Base transaction sent for one commitment: its `PacketSent` logs, from the endpoint, whose message is
 * the canonical AUTHORIZE message of that commitment. A cancel (kind 2) packet or another request's packet is not returned.
 */
export function authorizationPackets(logs: readonly { readonly address: Address; readonly topics: readonly Hex[]; readonly data: Hex }[], endpoint: Address, commitment: Hex): LzPacket[] {
  const found: LzPacket[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== endpoint.toLowerCase()) continue;
    try {
      const { args } = decodeEventLog({ abi: endpointV2Abi, eventName: 'PacketSent', data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      const packet = decodePacket(args.encodedPayload);
      if (isCanonicalAuthMessage(packet.message, AUTHORIZE, commitment)) found.push(packet);
    } catch { /* not a PacketSent, or not a packet this codec reads */ }
  }
  return found;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Registry selection for the Robinhood Chain side.
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * The market version to use: `--version <id>`, else the single active one. A MOONA version is addressed by its registry entry
 * only; no address is typed into an example.
 */
export function selectMarketVersion(versions: readonly MoonaVersion[], id: string | undefined): MoonaVersion {
  if (id !== undefined) {
    const named = versions.find((version) => version.id === id);
    if (!named) throw new Error(`registry/4663.json lists no version "${id}"`);
    return named;
  }
  const active = versions.filter((version) => version.status === 'active');
  const [only] = active;
  if (active.length !== 1 || !only) throw new Error(`registry/4663.json lists ${active.length} active versions: pass --version <id>`);
  return only;
}

export function requireVersionField<K extends 'rhReceiver' | 'intentRouter' | 'rhAuth'>(version: MoonaVersion, key: K): Address {
  const value = version[key];
  if (!value) throw new Error(`registry/4663.json version "${version.id}" lists no ${key}`);
  return value;
}

export function requireBytes32(flag: string, value: string | undefined): Hex {
  if (!value || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`--${flag} <0x + 64 hex characters> is required`);
  return value as Hex;
}

export function requireCaller(value: string | undefined): Address {
  if (!value || !isAddress(value, { strict: false })) throw new Error('--caller <address> is required: the account that would send the transaction (an eth_call is made from it)');
  return getAddress(value);
}

export function chainRpcNote(registry: ChainRegistry): string {
  return `RPC: set MOONA_RPC_${registry.chainId} (bring your own)`;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Simulation.
// ---------------------------------------------------------------------------------------------------------------------------

/** A client that can `eth_call` and `eth_estimateGas`. A viem `PublicClient` fits it. */
export interface SimulationClient {
  call(args: { account: Address; to: Address; data: Hex; value?: bigint }): Promise<unknown>;
  estimateGas(args: { account: Address; to: Address; data: Hex; value?: bigint }): Promise<bigint>;
}

export interface SimulationResult {
  readonly ok: boolean;
  /** The revert, by contract error name when the data decodes against a MOONA ABI, else the client's message. */
  readonly revert?: string;
  /** `eth_estimateGas` from the caller at the node's latest state, when the call succeeded. Not a protocol figure and not a guarantee. */
  readonly estimatedGas?: bigint;
}

const ERROR_ABIS: readonly Abi[] = [moonaRHReceiverAbi, moonaIntentRouterAbi, moonaTokenAbi, moonaRefundEscrowAbi, moonaBaseIngressAbi, [
  { type: 'error', name: 'LZ_InvalidNonce', inputs: [{ name: 'nonce', type: 'uint64' }] },
  { type: 'error', name: 'LZ_PayloadHashNotFound', inputs: [{ name: 'expected', type: 'bytes32' }, { name: 'actual', type: 'bytes32' }] },
  { type: 'error', name: 'LZ_PathNotVerifiable', inputs: [] },
  { type: 'error', name: 'LZ_Unauthorized', inputs: [] },
  { type: 'error', name: 'NoRelayerRefundToClaim', inputs: [] },
] as const];

/** The revert data somewhere in a viem error's cause chain, or undefined. */
export function revertData(error: unknown): Hex | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth += 1) {
    const data = (current as { data?: unknown }).data;
    if (typeof data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data)) return data as Hex;
    if (data && typeof data === 'object' && typeof (data as { data?: unknown }).data === 'string') return (data as { data: Hex }).data;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export function describeRevert(error: unknown): string {
  const data = revertData(error);
  if (data) {
    for (const abi of ERROR_ABIS) {
      try {
        const decoded = decodeErrorResult({ abi, data });
        return decoded.args && decoded.args.length ? `${decoded.errorName}(${decoded.args.map(String).join(', ')})` : decoded.errorName;
      } catch { /* try the next ABI */ }
    }
    return `revert data ${data}`;
  }
  return error instanceof Error ? error.message.split('\n')[0] ?? 'call failed' : 'call failed';
}

/** `eth_call` the prepared transaction from `caller` at the latest block. Never sends. */
export async function simulate(client: SimulationClient, caller: Address, tx: PreparedTx): Promise<SimulationResult> {
  const args = { account: caller, to: tx.to, data: tx.data, ...(tx.value > 0n ? { value: tx.value } : {}) };
  try {
    await client.call(args);
  } catch (error) {
    return { ok: false, revert: describeRevert(error) };
  }
  try {
    return { ok: true, estimatedGas: await client.estimateGas(args) };
  } catch {
    return { ok: true };
  }
}
