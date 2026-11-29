/**
 * Discovery (`Launched` decoding, identity, dedup, metadata join) and metadata verification.
 * Launch identity and names are the core harness's (fixtures/core-test-data.ts HARNESS_LAUNCH): placeholder addresses with
 * no economics, so every Launched figure is zero. The factory address and the tx/log positions are structure labels.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAddress, keccak256, toBytes, type Address } from 'viem';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { attachMetadata, decodeLaunch, uniqueByCurve } from '../examples/01-discover-launches.ts';
import { checkMetadata } from '../examples/02-token-info.ts';
import { dedupeLogs, logKey, settledBlock } from '../examples/_shared/logs.ts';
import { loadRegistry, MARKET_CHAIN_ID, versionByFactory, type MoonaVersion } from '../examples/_shared/registry.ts';
import { CANONICAL_IPFS_URI, HARNESS_LAUNCH } from '../fixtures/core-test-data.ts';
import { canonicalIpfsUri, canonicalTokenMetadataDocument, metadataGatewayResourceUrl, parseCanonicalTokenMetadata } from '../vendor/core/metadata.ts';
import { makeLog, txHash } from './helpers.ts';

const factory = getAddress('0x00000000000000000000000000000000000000f0');
const creator = HARNESS_LAUNCH.zero;
const zero = HARNESS_LAUNCH.zero;

const launched = (logIndex: number, tx = txHash('11'), curve: Address = HARNESS_LAUNCH.curve, token: Address = HARNESS_LAUNCH.token) =>
  makeLog(moonaFactoryAbi, 'Launched', {
    curve, token, creator, versionConfig: zero, creatorVault: zero, creatorTaxBps: 0n, creatorAllocationBps: 0n, creatorAllocationTokens: 0n,
    creatorAllocationGrossQuote: 0n, creatorAllocationNetQuote: 0n, vestingStart: 0n, vestingEnd: 0n,
  }, { address: factory, blockNumber: 100n, logIndex, transactionHash: tx });

const version = { id: 'v-structure', status: 'active', deploymentBlock: 0, factory } as unknown as MoonaVersion;

test('a Launched log decodes to the canonical identity: curve, token, creator, the emitting factory and its version', () => {
  const record = decodeLaunch(4663, launched(12), [version]);
  assert.equal(record.curve, getAddress(HARNESS_LAUNCH.curve));
  assert.equal(record.token, getAddress(HARNESS_LAUNCH.token));
  assert.equal(record.versionId, 'v-structure');
  assert.equal(record.factory, factory);
  assert.equal(record.key, `4663-${txHash('11')}-12`);
  assert.equal(record.metadataURI, null);
});

test('a launch from an unregistered factory is still decoded, with no version', () => {
  assert.equal(decodeLaunch(4663, launched(12), []).versionId, null);
  assert.equal(versionByFactory([version], factory.toLowerCase() as Address)?.id, 'v-structure', 'factory match ignores address case');
});

test('overlapping reads cannot list a launch twice: by log key and by curve', () => {
  const same = [launched(12), launched(12), launched(12)];
  assert.equal(dedupeLogs(4663, same).length, 1);
  const records = [decodeLaunch(4663, launched(12), [version]), decodeLaunch(4663, launched(12, txHash('22')), [version])];
  assert.equal(uniqueByCurve(records).length, 1, 'one curve is one launch even if two logs claim it');
  assert.notEqual(logKey(4663, launched(12)), logKey(8453, launched(12)), 'the chain is part of the identity');
});

test('MetadataAnchored joins to its launch by curve; the first anchoring wins', () => {
  const anchor = (uri: string, hash: `0x${string}`, index: number) =>
    makeLog(moonaFactoryAbi, 'MetadataAnchored', { curve: HARNESS_LAUNCH.curve, token: HARNESS_LAUNCH.token, metadataURI: uri, metadataHash: hash }, { address: factory, blockNumber: 100n, logIndex: index, transactionHash: txHash('11') });
  const hash = keccak256(toBytes('document'));
  const [joined] = attachMetadata([decodeLaunch(4663, launched(12), [version])], [anchor(CANONICAL_IPFS_URI, hash, 14), anchor('ipfs://later', hash, 15)]);
  assert.equal(joined?.metadataURI, CANONICAL_IPFS_URI);
  assert.equal(joined?.metadataHash, hash);
});

test('an indexer reads only settled blocks: head minus the registry reorg depth, never below zero', () => {
  const depth = loadRegistry(MARKET_CHAIN_ID).finality.reorgDepthBlocks;
  assert.equal(settledBlock(BigInt(depth) * 5n, depth), BigInt(depth) * 4n);
  assert.equal(settledBlock(BigInt(depth), depth), 0n);
});

const document = { name: HARNESS_LAUNCH.name, symbol: HARNESS_LAUNCH.symbol, description: '', image: CANONICAL_IPFS_URI, links: {} };

test('the canonical ipfs URI from the core tests passes the V1 rule; lookalikes do not', () => {
  assert.equal(canonicalIpfsUri(CANONICAL_IPFS_URI), true);
  assert.equal(canonicalIpfsUri(`${CANONICAL_IPFS_URI}/path`), false);
  assert.equal(canonicalIpfsUri(CANONICAL_IPFS_URI.toUpperCase()), false);
  assert.equal(canonicalIpfsUri('https://example.invalid/x'), false);
  assert.match(metadataGatewayResourceUrl('https://gateway.invalid/', CANONICAL_IPFS_URI) ?? '', /^https:\/\/gateway\.invalid\/ipfs\/bafkrei/);
  assert.equal(metadataGatewayResourceUrl('ftp://gateway.invalid', CANONICAL_IPFS_URI), null);
});

test('metadata is accepted only if the bytes hash to the anchored value, and then only in the V1 shape', () => {
  const text = canonicalTokenMetadataDocument(document);
  assert.ok(text);
  const bytes = new TextEncoder().encode(text);
  const ok = checkMetadata(bytes, keccak256(bytes));
  assert.equal(ok.hashMatches, true);
  assert.deepEqual(ok.document, parseCanonicalTokenMetadata(document));
  assert.deepEqual(checkMetadata(bytes, keccak256(toBytes('other'))), { hashMatches: false, document: null });
  const extra = new TextEncoder().encode(JSON.stringify({ ...document, extra: 1 }));
  const wrongShape = checkMetadata(extra, keccak256(extra));
  assert.equal(wrongShape.hashMatches, true);
  assert.equal(wrongShape.document, null, 'an unknown key is refused: the document is not the V1 shape');
  const notJson = new TextEncoder().encode('not json');
  assert.deepEqual(checkMetadata(notJson, keccak256(notJson)), { hashMatches: true, document: null });
});
