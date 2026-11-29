/**
 * The cross-chain request encodings, exactly as `MoonaXchainTypes.sol` defines
 * them, plus LayerZero's PacketV1 layout and Across's `FundsDeposited` record.
 *
 * Every tuple shape comes from a GENERATED ABI (the compiled ABIs of this repository: `abis/` and `vendor/core/MoonaAcrossV3Adapter.ts`), never a hand copy: `Request` is the input of
 * `MoonaBaseIngress.cancel`, `Ticket`/`RelayData` the output of `MoonaAcrossV3Adapter.deposit`. Only the
 * scalar header of `commitment` is written out here, field for field against the Solidity, and it is pinned
 * by tests against commitments the real contracts emitted (the protocol's `codec.test.ts` and its Solidity vector test, transcribed in `fixtures/core-test-data.ts`).
 */
import {
  concat, decodeAbiParameters, encodeAbiParameters, getAddress, hexToBigInt, hexToNumber, keccak256, size, slice,
  toBytes, type AbiParameter, type Address, type Hex,
} from 'viem';
import { moonaBaseIngressAbi } from '@moona/abis/MoonaBaseIngress';
import { moonaAcrossV3AdapterAbi } from '@moona/abis/MoonaAcrossV3Adapter';

export const XCHAIN_VERSION = 2;
export const XCHAIN_DOMAIN: Hex = keccak256(toBytes('MOONA_XCHAIN_COMMITMENT_V2'));
export const AUTHORIZE = 1;
export const CANCEL = 2;
export const Action = Object.freeze({ NONE: 0, CREATE: 1, BUY: 2 } as const);
export type ActionCode = typeof Action[keyof typeof Action];

/** `MoonaRHReceiver.Terminal`. */
export const Terminal = Object.freeze({ OPEN: 0, CREATED: 1, CANCELLED: 2, REFUNDED: 3, BOUGHT: 4 } as const);
export type TerminalCode = typeof Terminal[keyof typeof Terminal];

export interface XLaunchRequest {
  readonly name: string;
  readonly symbol: string;
  readonly metadataURI: string;
  readonly metadataHash: Hex;
  readonly creatorTaxBps: bigint;
  readonly allocationBps: bigint;
  readonly userSalt: Hex;
  readonly anchorMetadata: boolean;
}

export interface XBuyParams {
  readonly token: Address;
  readonly minOut: bigint;
  readonly recipient: Address;
}

/** `MoonaXchainTypes.Request`. Field order is the struct's. */
export interface XRequest {
  readonly sourceChain: bigint;
  readonly ingress: Address;
  readonly destinationChain: bigint;
  readonly receiver: Address;
  readonly factory: Address;
  readonly creator: Address;
  readonly nonce: bigint;
  readonly principal: bigint;
  readonly executionBudget: bigint;
  readonly executionReward: bigint;
  readonly expiry: bigint;
  /** The one address that may call `tryBuy` besides the buyer: inside the commitment, never zero. */
  readonly executor: Address;
  readonly launch: XLaunchRequest;
  readonly action: number;
  readonly refundTo: Address;
  readonly buy: XBuyParams;
}

export interface XRelayData {
  readonly depositor: Hex;
  readonly recipient: Hex;
  readonly exclusiveRelayer: Hex;
  readonly inputToken: Hex;
  readonly outputToken: Hex;
  readonly inputAmount: bigint;
  readonly outputAmount: bigint;
  readonly originChainId: bigint;
  readonly depositId: bigint;
  readonly fillDeadline: number;
  readonly exclusivityDeadline: number;
  readonly message: Hex;
}

export interface XTicket {
  readonly sourcePool: Address;
  readonly destinationPool: Address;
  readonly destinationChain: bigint;
  readonly relay: XRelayData;
}

type TupleParameter = AbiParameter & { readonly components: readonly AbiParameter[] };

function tuple(parameter: unknown, label: string): TupleParameter {
  const value = parameter as Partial<TupleParameter> | undefined;
  if (!value || value.type !== 'tuple' || !Array.isArray(value.components)) {
    throw new Error(`@moona/xchain: generated ABI no longer carries the ${label} tuple`);
  }
  return value as TupleParameter;
}

function component(parent: TupleParameter, name: string): TupleParameter {
  return tuple(parent.components.find(entry => entry.name === name), `${parent.name ?? 'tuple'}.${name}`);
}

const cancelFunction = moonaBaseIngressAbi.find(entry => entry.type === 'function' && entry.name === 'cancel');
const depositFunction = moonaAcrossV3AdapterAbi.find(entry => entry.type === 'function' && entry.name === 'deposit');

/** `MoonaXchainTypes.Request`, from `MoonaBaseIngress.cancel(Request,bytes,uint256)`. */
export const REQUEST_TUPLE: TupleParameter = tuple(cancelFunction?.inputs[0], 'Request');
const LAUNCH_TUPLE = component(REQUEST_TUPLE, 'launch');
const BUY_TUPLE = component(REQUEST_TUPLE, 'buy');
/** `MoonaXchainTypes.Ticket`, from `MoonaAcrossV3Adapter.deposit(...) returns (Ticket)`. */
export const TICKET_TUPLE: TupleParameter = tuple(depositFunction?.outputs[0], 'Ticket');
/** `MoonaXchainTypes.RelayData`, the exact Across V3 struct the SpokePools fill. */
export const RELAY_TUPLE: TupleParameter = component(TICKET_TUPLE, 'relay');

/** `MoonaXchainTypes.paramsHash`. */
export function paramsHash(r: XRequest): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: 'address' }, LAUNCH_TUPLE, BUY_TUPLE, { type: 'uint256' }, { type: 'uint256' }],
    [r.factory, r.launch, r.buy, r.executionBudget, r.executionReward],
  ));
}

/** `MoonaXchainTypes.commitment`: the request's sole business key on both chains. */
export function commitment(r: XRequest): Hex {
  return keccak256(encodeAbiParameters(
    [
      { type: 'bytes32' }, { type: 'uint16' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' },
      { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint8' }, { type: 'bytes32' },
      { type: 'uint256' }, { type: 'address' }, { type: 'uint64' },
      { type: 'address' },
    ],
    [
      XCHAIN_DOMAIN, XCHAIN_VERSION, r.sourceChain, r.destinationChain, r.ingress, r.receiver, r.creator, r.nonce,
      r.action, paramsHash(r), r.principal, r.refundTo, r.expiry, r.executor,
    ],
  ));
}

/** `MoonaXchainTypes.message`: the Across deposit message. */
export function requestMessage(r: XRequest): Hex {
  return encodeAbiParameters([{ type: 'uint16' }, { type: 'bytes32' }, REQUEST_TUPLE], [XCHAIN_VERSION, commitment(r), r]);
}

/** `MoonaXchainTypes.authMessage`: the LayerZero payload for AUTHORIZE (1) or CANCEL (2). */
export function authMessage(r: XRequest, kind: typeof AUTHORIZE | typeof CANCEL): Hex {
  return encodeAbiParameters(
    [{ type: 'uint16' }, { type: 'uint8' }, { type: 'bytes32' }, REQUEST_TUPLE],
    [XCHAIN_VERSION, kind, commitment(r), r],
  );
}

/**
 * Is `message` exactly the current-version `authMessage(r, kind)` of the request it carries, for the commitment `claimed`?
 * False for anything else, and in particular for a VERSION 1 message: its request tuple is one word shorter, so it either
 * fails to decode as the current tuple or carries version 1, and neither is accepted. Never throws.
 */
export function isCanonicalAuthMessage(message: Hex, kind: typeof AUTHORIZE | typeof CANCEL, claimed: Hex): boolean {
  try {
    const [version, messageKind, c, request] = decodeAbiParameters(
      [{ type: 'uint16' }, { type: 'uint8' }, { type: 'bytes32' }, REQUEST_TUPLE], message);
    const r = request as unknown as XRequest;
    const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();
    return version === XCHAIN_VERSION && messageKind === kind && same(c, claimed) && same(commitment(r), claimed)
      && same(authMessage(r, kind), message);
  } catch {
    return false;
  }
}

/** Decode the `request` bytes of `MoonaBaseIngress.Requested` (`abi.encode(X.Request)`). */
export function decodeRequest(encoded: Hex): XRequest {
  const [value] = decodeAbiParameters([REQUEST_TUPLE], encoded);
  return value as unknown as XRequest;
}

/** Decode the `ticket` bytes of `MoonaBaseIngress.Requested` (`abi.encode(X.Ticket)`). */
export function decodeTicket(encoded: Hex): XTicket {
  const [value] = decodeAbiParameters([TICKET_TUPLE], encoded);
  return value as unknown as XTicket;
}

/** `MoonaXchainTypes.relayHash`: the destination SpokePool's `fillStatuses` key for this deposit. */
export function relayHash(relay: XRelayData, destinationChain: bigint): Hex {
  return keccak256(encodeAbiParameters([RELAY_TUPLE, { type: 'uint256' }], [relay, destinationChain]));
}

export function addressWord(value: Address): Hex {
  return `0x${value.slice(2).toLowerCase().padStart(64, '0')}`;
}

export function wordAddress(word: Hex): Address {
  if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(word)) throw new Error('@moona/xchain: word is not an address');
  return getAddress(`0x${word.slice(26)}`);
}

/** One LayerZero V2 packet, as `EndpointV2` emits it in `PacketSent(bytes encodedPayload, bytes, address)`. */
export interface LzPacket {
  /** PacketV1 header, bytes [0, 81): what `ReceiveUln302.verify`/`commitVerification` take. */
  readonly header: Hex;
  readonly nonce: bigint;
  readonly srcEid: number;
  /** The sending application as a bytes32 word. */
  readonly sender: Hex;
  readonly dstEid: number;
  readonly receiver: Address;
  readonly guid: Hex;
  readonly message: Hex;
  /** `keccak256(guid ‖ message)`: what the endpoint stores as `inboundPayloadHash` once verified. */
  readonly payloadHash: Hex;
}

/** PacketV1Codec: version(1) nonce(8) srcEid(4) sender(32) dstEid(4) receiver(32) | guid(32) | message. */
export function decodePacket(encoded: Hex): LzPacket {
  if (size(encoded) < 113) throw new Error('@moona/xchain: LayerZero packet too short');
  if (hexToNumber(slice(encoded, 0, 1)) !== 1) throw new Error('@moona/xchain: unsupported LayerZero packet version');
  const guid = slice(encoded, 81, 113);
  const message = size(encoded) > 113 ? slice(encoded, 113) : '0x';
  return Object.freeze({
    header: slice(encoded, 0, 81),
    nonce: hexToBigInt(slice(encoded, 1, 9)),
    srcEid: hexToNumber(slice(encoded, 9, 13)),
    sender: slice(encoded, 13, 45),
    dstEid: hexToNumber(slice(encoded, 45, 49)),
    receiver: wordAddress(slice(encoded, 49, 81)),
    guid,
    message,
    payloadHash: keccak256(concat([guid, message])),
  });
}
