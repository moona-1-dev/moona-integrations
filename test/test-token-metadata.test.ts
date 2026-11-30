/**
 * The metadata of MOONA's mainnet integration test tokens (fixtures/mainnet-test-tokens): each document passes the V1
 * checks against its anchored hash, name and symbol, and each file's CIDv1 (raw codec, sha2-256) is the URI it is named by.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keccak256 } from 'viem';
import { canonicalIpfsUri, validTokenImageBytes, verifiedTokenMetadataDocument } from '../vendor/core/metadata.ts';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'mainnet-test-tokens');
const read = (file: string) => new Uint8Array(fs.readFileSync(path.join(DIR, file)));

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
/** CIDv1, raw codec (0x55), sha2-256 multihash (0x12, 32 bytes), multibase base32 (`b`). */
const rawCid = (bytes: Uint8Array) =>
  `ipfs://b${base32(Uint8Array.from([0x01, 0x55, 0x12, 0x20, ...createHash('sha256').update(bytes).digest()]))}`;

const IMAGE = 'ipfs://bafkreiak33xaufs4w3lrxcpcra5spco7xw2pvr4pxkuztwes2bkpxcnq5i';
const TOKENS = [
  { file: 'MTEST.json', name: 'MOONA Integration Test', symbol: 'MTEST',
    uri: 'ipfs://bafkreich7u5ctskkxinf6eygdp7v4w32hjvzge6usiojqr6v7igqs6gftm',
    hash: '0x1c99e7893888735e4805a021e1c650fb203a6d3b8ea674241b90916aa7cf4bfb' },
  { file: 'MTESTB.json', name: 'MOONA Integration Test B', symbol: 'MTESTB',
    uri: 'ipfs://bafkreigrr63d43ghd3vrosdbhna6fu6ew6d4ggw55rkrznmls4yoeizvx4',
    hash: '0x13fb7c5e2c83d3b06fa36b0b1f68df0c7ce6e99cb610c2316212d64f325c5d75' },
] as const;

test('the image is an accepted raster and its CID is the one both documents name', () => {
  const image = read('image.jpg');
  assert.ok(validTokenImageBytes(image));
  assert.equal(rawCid(image), IMAGE);
});

for (const token of TOKENS) {
  test(`${token.symbol}: hash, CID, V1 schema, canonical form and identity all match the anchored values`, () => {
    const bytes = read(token.file);
    assert.equal(keccak256(bytes), token.hash);
    assert.equal(rawCid(bytes), token.uri);
    assert.ok(canonicalIpfsUri(token.uri));
    const checked = verifiedTokenMetadataDocument(bytes, { metadataHash: token.hash, name: token.name, symbol: token.symbol });
    assert.ok(checked.ok, JSON.stringify(checked));
    assert.equal(checked.document.image, IMAGE);
  });
}

test('one changed byte is refused: the hash no longer matches', () => {
  const bytes = read('MTEST.json');
  const at = bytes.length - 2;
  bytes[at] = (bytes[at] as number) ^ 1;
  const checked = verifiedTokenMetadataDocument(bytes, { metadataHash: TOKENS[0].hash, name: TOKENS[0].name, symbol: TOKENS[0].symbol });
  assert.deepEqual(checked, { ok: false, reason: 'hash' });
});
