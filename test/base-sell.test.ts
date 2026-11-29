/**
 * The Base SELL typed data and signature (`examples/09-base-sell-sign.ts`), offline. The vector is `fixtures/sell-intent-vector.ts`:
 * computed from the protocol's `MoonaSellIntent.sol` definition with Foundry (not pinned by a protocol test; see that file). No key is
 * stored: keys are generated at test time.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { concat, encodeAbiParameters, hashTypedData, keccak256, recoverAddress, recoverTypedDataAddress, toBytes, type Address } from 'viem';
import {
  SELL_INTENT_DOMAIN_NAME, buildSellIntent, firstUnusedNonce, nonceExecutor, sellIntentDomainSeparator, sellIntentTypes, sellIntentViolations, sellNonce,
  signSellIntent, SellIntentRuleError, type SellIntentInput,
} from '../examples/09-base-sell-sign.ts';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { SELL_INTENT_VECTOR as V } from '../fixtures/sell-intent-vector.ts';

const input: SellIntentInput = { ...V.input };

test('the digest equals the vector computed from the Solidity definition (separator, struct hash and 0x1901 digest)', () => {
  const built = buildSellIntent(input);
  assert.equal(built.digest, V.digest);
  assert.equal(built.nonce, V.nonce);
  assert.equal(sellIntentDomainSeparator(8453, input.anchor), V.domainSeparator);
});

test('the digest is also what the Solidity encoding gives when rebuilt by hand here: type hash, abi.encode of the fields, 0x1901', () => {
  const typeString = 'SellIntent(address seller,address token,uint256 tokensIn,uint256 minQuoteOutCurve,uint256 minQuoteOutPool,uint256 maxBridgeFee,uint256 marketChainId,uint256 payoutChainId,address router,uint256 nonce,uint256 deadline)';
  assert.equal(keccak256(toBytes(typeString)), V.typeHash);
  // the wallet's type list, joined, is that string: order and types are the signature
  const fromTypes = `SellIntent(${sellIntentTypes.SellIntent.map((field) => `${field.type} ${field.name}`).join(',')})`;
  assert.equal(fromTypes, typeString);
  const m = buildSellIntent(input).typedData.message;
  const structHash = keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
    [V.typeHash, m.seller, m.token, m.tokensIn, m.minQuoteOutCurve, m.minQuoteOutPool, m.maxBridgeFee, m.marketChainId, m.payoutChainId, m.router, m.nonce, m.deadline],
  ));
  assert.equal(structHash, V.structHash);
  assert.equal(keccak256(concat(['0x1901', V.domainSeparator, structHash])), V.digest);
});

test('the typed data is Base-scoped: domain name, version 1, chain 8453, the Base anchor; market chain 4663; the executor is bound in the nonce', () => {
  const { typedData, nonce } = buildSellIntent(input);
  assert.deepEqual(typedData.domain, { name: SELL_INTENT_DOMAIN_NAME, version: '1', chainId: 8453, verifyingContract: input.anchor });
  assert.equal(typedData.primaryType, 'SellIntent');
  assert.equal(typedData.message.marketChainId, 4663n);
  assert.equal(typedData.message.payoutChainId, 8453n);
  assert.equal(typedData.message.router, input.router);
  assert.equal(typedData.message.nonce >> 96n, BigInt(input.executor));
  assert.equal(nonceExecutor(nonce).toLowerCase(), input.executor);
  assert.equal(nonce & ((1n << 96n) - 1n), input.nonceCounter);
  assert.equal(hashTypedData(typedData), V.digest);
});

test('the signature a separate EIP-712 implementation (cast) produced over the vector recovers the seller from the digest built here', async () => {
  const { typedData, digest } = buildSellIntent(input);
  assert.equal((await recoverTypedDataAddress({ ...typedData, signature: V.signature })).toLowerCase(), input.seller.toLowerCase());
  assert.equal((await recoverAddress({ hash: digest, signature: V.signature })).toLowerCase(), input.seller.toLowerCase());
});

test('signing with a key generated now gives a 65-byte signature that recovers the seller', async () => {
  const key = generatePrivateKey();
  const seller = privateKeyToAccount(key).address;
  const { typedData, digest } = buildSellIntent({ ...input, seller });
  const signature = await signSellIntent(typedData, key);
  assert.equal((await recoverTypedDataAddress({ ...typedData, signature })).toLowerCase(), seller.toLowerCase());
  assert.equal((await recoverAddress({ hash: digest, signature })).toLowerCase(), seller.toLowerCase());
  assert.equal((signature.length - 2) / 2, 65, 'the contracts accept a 65-byte ECDSA signature and nothing else');
});

test('a key that is not the seller\'s is refused: the contracts require the recovered signer to equal the seller', async () => {
  const { typedData } = buildSellIntent({ ...input, seller: '0x00000000000000000000000000000000000000d9' as Address });
  await assert.rejects(signSellIntent(typedData, generatePrivateKey()), /does not belong to the seller/);
});

test('the nonce is `executor << 96 | n`; n must fit in 96 bits', () => {
  assert.equal(sellNonce(input.executor, 0n), BigInt(input.executor) << 96n);
  assert.equal(sellNonce(input.executor, 5n) - sellNonce(input.executor, 0n), 5n);
  assert.throws(() => sellNonce(input.executor, 1n << 96n), /96 bits/);
  assert.throws(() => sellNonce(input.executor, -1n), /96 bits/);
});

test('the unused nonce is the first n whose bit the token has not consumed, by a bounded scan of sellIntentNonceUsed', async () => {
  const used = new Set([sellNonce(input.executor, 0n), sellNonce(input.executor, 1n), sellNonce(input.executor, 3n)]);
  const reads: bigint[] = [];
  const nonce = await firstUnusedNonce(async (candidate) => { reads.push(candidate); return used.has(candidate); }, input.executor, 8);
  assert.equal(nonce, sellNonce(input.executor, 2n));
  assert.equal(reads.length, 3);
  await assert.rejects(firstUnusedNonce(async () => true, input.executor, 4), /no unused nonce among the first 4/);
  await assert.rejects(firstUnusedNonce(async () => false, input.executor, 0), /1 to 4096/);
});

test('the builder refuses each term the token or the router would refuse', () => {
  const cases: [string, Partial<SellIntentInput>, RegExp][] = [
    ['zero seller', { seller: '0x0000000000000000000000000000000000000000' }, /seller must not be the zero address/],
    ['zero token', { token: '0x0000000000000000000000000000000000000000' }, /IntentWrongToken/],
    ['zero amount', { tokensIn: 0n }, /IntentZeroAmount/],
    ['wrong market chain', { marketChainId: 1 }, /IntentWrongChain, WrongMarketChain/],
    ['payout chain differs from the router\'s', { payoutChainId: 1 }, /WrongPayoutChain/],
    ['zero router', { router: '0x0000000000000000000000000000000000000000' }, /WrongRouter/],
    ['deadline passed', { deadline: input.marketNow - 1n }, /Expired, IntentExpired/],
    ['zero executor', { executor: '0x0000000000000000000000000000000000000000' }, /executor is required/],
    ['nonce counter too large', { nonceCounter: 1n << 96n }, /96 bits/],
    ['nonce used', { nonceUsed: true }, /IntentUsed/],
    ['a floor under the router\'s bridgeFloor', { minQuoteOutPool: input.bridgeFloor - 1n }, /BelowBridgeMinimum/],
    ['both floors zero', { minQuoteOutCurve: 0n, minQuoteOutPool: 0n }, /BelowBridgeMinimum/],
    ['seller holds fewer tokens than tokensIn', { sellerBalance: input.tokensIn - 1n }, /holds fewer tokens/],
  ];
  assert.deepEqual(sellIntentViolations(input), []);
  assert.deepEqual(sellIntentViolations({ ...input, sellerBalance: input.tokensIn, nonceUsed: false }), []);
  for (const [label, change, pattern] of cases) {
    const violations = sellIntentViolations({ ...input, ...change });
    assert.ok(violations.some((violation) => pattern.test(violation)), `${label}: expected ${pattern}, got ${JSON.stringify(violations)}`);
    assert.throws(() => buildSellIntent({ ...input, ...change }), SellIntentRuleError);
  }
});

test('the deadline is inclusive: an intent whose deadline equals Robinhood Chain\'s block time is still valid', () => {
  assert.deepEqual(sellIntentViolations({ ...input, deadline: input.marketNow }), []);
});
