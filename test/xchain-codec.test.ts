/**
 * The vendored request codec (`vendor/core/codec.ts`) against the golden vectors the protocol's Solidity library produced
 * (`fixtures/core-test-data.ts` `XCHAIN_GOLDEN`). Offline.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, keccak256, type Hex } from 'viem';
import {
  AUTHORIZE, CANCEL, REQUEST_TUPLE, XCHAIN_DOMAIN, XCHAIN_VERSION, authMessage, commitment, decodeRequest, isCanonicalAuthMessage, paramsHash,
  requestMessage, type XRequest,
} from '../vendor/core/codec.ts';
import { XCHAIN_GOLDEN } from '../fixtures/core-test-data.ts';

const create: XRequest = XCHAIN_GOLDEN.create;
const buy: XRequest = { ...create, nonce: XCHAIN_GOLDEN.buy.nonce, principal: XCHAIN_GOLDEN.buy.principal, action: XCHAIN_GOLDEN.buy.action, buy: XCHAIN_GOLDEN.buy.buy,
  launch: { name: '', symbol: '', metadataURI: '', metadataHash: `0x${'00'.repeat(32)}`, creatorTaxBps: 0n, allocationBps: 0n, userSalt: `0x${'00'.repeat(32)}`, anchorMetadata: false } };

test('the codec is version 2 with the protocol\'s commitment domain', () => {
  assert.equal(XCHAIN_VERSION, 2);
  assert.equal(XCHAIN_DOMAIN, XCHAIN_GOLDEN.domain);
});

test('a CREATE request reproduces the protocol\'s paramsHash, commitment, Across message and authorisation hashes', () => {
  const golden = XCHAIN_GOLDEN.createHashes;
  assert.equal(paramsHash(create), golden.paramsHash);
  assert.equal(commitment(create), golden.commitment);
  assert.equal(keccak256(requestMessage(create)), golden.messageHash);
  assert.equal(keccak256(authMessage(create, AUTHORIZE)), golden.authorizeHash);
  assert.equal(keccak256(authMessage(create, CANCEL)), golden.cancelHash);
});

test('a BUY request reproduces the protocol\'s paramsHash, commitment, Across message and authorisation hashes', () => {
  const golden = XCHAIN_GOLDEN.buyHashes;
  assert.equal(paramsHash(buy), golden.paramsHash);
  assert.equal(commitment(buy), golden.commitment);
  assert.equal(keccak256(requestMessage(buy)), golden.messageHash);
  assert.equal(keccak256(authMessage(buy, AUTHORIZE)), golden.authorizeHash);
  assert.equal(keccak256(authMessage(buy, CANCEL)), golden.cancelHash);
});

test('the executor is inside the commitment and outside paramsHash', () => {
  const other: XRequest = { ...buy, executor: '0x00000000000000000000000000000000000000f7' };
  assert.equal(paramsHash(other), paramsHash(buy));
  assert.notEqual(commitment(other), commitment(buy));
});

test('changing any single field moves the commitment', () => {
  const base = commitment(create);
  const variants: XRequest[] = [
    { ...create, nonce: create.nonce + 1n }, { ...create, principal: create.principal + 1n }, { ...create, expiry: create.expiry + 1n },
    { ...create, executionBudget: 1n, executionReward: 1n }, { ...create, creator: buy.buy.token }, { ...create, refundTo: buy.buy.token },
    { ...create, launch: { ...create.launch, name: 'Golder' } }, { ...create, receiver: buy.buy.token }, { ...create, factory: buy.buy.token },
  ];
  for (const variant of variants) assert.notEqual(commitment(variant), base);
});

test('the request bytes of Requested decode back to the request, and a current authorisation message is canonical', () => {
  const decoded = decodeRequest(encodeAbiParameters([REQUEST_TUPLE], [create]));
  assert.equal(commitment(decoded), commitment(create));
  assert.equal(isCanonicalAuthMessage(authMessage(create, AUTHORIZE), AUTHORIZE, commitment(create)), true);
  assert.equal(isCanonicalAuthMessage(authMessage(create, CANCEL), AUTHORIZE, commitment(create)), false);
  assert.equal(isCanonicalAuthMessage('0x' as Hex, AUTHORIZE, commitment(create)), false);
});
