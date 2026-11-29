import { keccak256 } from 'viem';

export interface CanonicalTokenMetadata {
  readonly name: string;
  readonly symbol: string;
  readonly description: string;
  readonly image: `ipfs://${string}`;
  readonly links: {
    readonly website?: string;
    readonly x?: string;
    readonly telegram?: string;
  };
}

export const TOKEN_METADATA_MAX_BYTES = 32 * 1024;
export const TOKEN_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const TOKEN_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/** Validate the byte signature of the raster formats accepted as immutable token imagery. */
export function validTokenImageBytes(bytes: Uint8Array): boolean {
  const png = bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a;
  const jpeg = bytes.length >= 3
    && bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff;
  const webp = bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50;
  return png || jpeg || webp;
}

const CID_V1_BASE32 = /^b[a-z2-7]{7,127}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** RFC 4648 base32 (lower case, no padding) as multibase `b` uses it; null on a character outside the alphabet. */
export function decodeBase32(value: string): Uint8Array | null {
  const output: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of value) {
    const digit = BASE32.indexOf(character);
    if (digit < 0) return null;
    buffer = (buffer << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >>> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  if (bits > 0 && buffer !== 0) return null;
  return Uint8Array.from(output);
}

/** An unsigned LEB128 varint (multiformats) at `offset`, bounded to 2^49; null when truncated or too long. */
export function readVarint(bytes: Uint8Array, offset: number): { value: number; next: number } | null {
  let value = 0;
  let shift = 0;
  for (let index = offset; index < bytes.length && shift <= 49; index += 1) {
    const byte = bytes[index]!;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: index + 1 };
    shift += 7;
  }
  return null;
}

function validCidV1Bytes(bytes: Uint8Array): boolean {
  const version = readVarint(bytes, 0);
  if (!version || version.value !== 1) return false;
  const codec = readVarint(bytes, version.next);
  if (!codec || codec.value <= 0) return false;
  const hashCode = readVarint(bytes, codec.next);
  if (!hashCode || hashCode.value <= 0) return false;
  const digestLength = readVarint(bytes, hashCode.next);
  return Boolean(digestLength && digestLength.value > 0 && digestLength.next + digestLength.value === bytes.length);
}

/** V1 accepts one canonical representation: a lower-case CIDv1 base32 URI with no path/query/fragment. */
export function canonicalIpfsCid(uri: string): string | null {
  if (!uri.startsWith('ipfs://')) return null;
  const cid = uri.slice('ipfs://'.length);
  if (!CID_V1_BASE32.test(cid)) return null;
  const bytes = decodeBase32(cid.slice(1));
  return bytes && validCidV1Bytes(bytes) ? cid : null;
}

export function canonicalIpfsUri(uri: string): uri is `ipfs://${string}` {
  return canonicalIpfsCid(uri) !== null;
}

/** Resolve only a validated CID through a trusted, configured HTTP(S) gateway. */
export function metadataGatewayResourceUrl(gatewayValue: string, uri: string): string | null {
  const cid = canonicalIpfsCid(uri);
  if (!cid) return null;
  try {
    const gateway = new URL(gatewayValue);
    if ((gateway.protocol !== 'http:' && gateway.protocol !== 'https:') || gateway.username || gateway.password) return null;
    gateway.pathname = `${gateway.pathname.replace(/\/$/, '')}/ipfs/${cid}`;
    gateway.search = '';
    gateway.hash = '';
    return gateway.toString();
  } catch {
    return null;
  }
}

export function safeMetadataLink(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Parses the immutable V1 document without turning unknown/untrusted JSON into product metadata. */
export function parseCanonicalTokenMetadata(value: unknown): CanonicalTokenMetadata | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !['name', 'symbol', 'description', 'image', 'links'].includes(key))) return null;
  if (typeof row.name !== 'string' || !row.name.trim()) return null;
  if (typeof row.symbol !== 'string' || !row.symbol.trim()) return null;
  if (typeof row.description !== 'string') return null;
  if (typeof row.image !== 'string' || !canonicalIpfsUri(row.image)) return null;
  if (!row.links || typeof row.links !== 'object' || Array.isArray(row.links)) return null;
  const links = row.links as Record<string, unknown>;
  if (Object.keys(links).some((key) => !['website', 'x', 'telegram'].includes(key))) return null;
  for (const key of ['website', 'x', 'telegram'] as const) {
    const candidate = links[key];
    if (candidate !== undefined && (typeof candidate !== 'string' || safeMetadataLink(candidate) === null)) return null;
  }
  return {
    name: row.name.trim(),
    symbol: row.symbol.trim(),
    description: row.description.trim(),
    image: row.image,
    links: {
      ...(typeof links.website === 'string' ? { website: safeMetadataLink(links.website)! } : {}),
      ...(typeof links.x === 'string' ? { x: safeMetadataLink(links.x)! } : {}),
      ...(typeof links.telegram === 'string' ? { telegram: safeMetadataLink(links.telegram)! } : {}),
    },
  };
}

/** Stable exact bytes used by Create, IPFS and independent indexer verification. */
export function canonicalTokenMetadataDocument(value: unknown): string | null {
  const document = parseCanonicalTokenMetadata(value);
  return document ? JSON.stringify(document) : null;
}

export type MetadataDocumentRefusal = 'hash' | 'encoding' | 'schema' | 'non-canonical' | 'identity';

/**
 * A metadata document's bytes checked against what the chain committed, in the resolver's order: keccak256 equals the
 * anchored `metadataHash`; strict UTF-8 JSON; the V1 schema; byte-for-byte canonical form; the launched name and symbol.
 * The protocol's own metadata retrieval and indexer apply the same checks, in the same order.
 */
export function verifiedTokenMetadataDocument(bytes: Uint8Array, commitment: { readonly metadataHash: string; readonly name: string; readonly symbol: string }):
  { readonly ok: true; readonly document: CanonicalTokenMetadata } | { readonly ok: false; readonly reason: MetadataDocumentRefusal } {
  if (keccak256(bytes).toLowerCase() !== commitment.metadataHash.toLowerCase()) return { ok: false, reason: 'hash' };
  let text: string, value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'encoding' };
  }
  const document = parseCanonicalTokenMetadata(value);
  if (!document) return { ok: false, reason: 'schema' };
  if (canonicalTokenMetadataDocument(document) !== text) return { ok: false, reason: 'non-canonical' };
  if (document.name !== commitment.name || document.symbol !== commitment.symbol) return { ok: false, reason: 'identity' };
  return { ok: true, document };
}
