/**
 * Transaction builders: calldata is decoded back and compared with the documented layout. Amounts are the core's
 * post-graduation test figures (fixtures/core-test-data.ts); the pool is the recorded graduation (vendor/core/real-graduation.ts).
 * Addresses other than those, and the deadline, are structure labels.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeAbiParameters, decodeFunctionData, getAddress, keccak256, toBytes, zeroAddress, type Hex } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { buildApprove, buildCurveBuy, buildCurveSell, buildLaunch } from '../examples/03-quote-and-build.ts';
import { encodeExactInputSingle } from '../examples/_shared/v4-external.ts';
import type { MoonaVersion } from '../examples/_shared/registry.ts';
import { GUARD_TRACE, HARNESS_LAUNCH, TRADE_FEE } from '../fixtures/core-test-data.ts';
import { REAL } from '../vendor/core/real-graduation.ts';
import { v4PoolKey, v4PoolKeyAbiType } from '../vendor/core/v4-pool.ts';

const user = getAddress('0x00000000000000000000000000000000000000b1');
const universalRouter = getAddress('0x00000000000000000000000000000000000000f3');
const deadline = 1_700_009_300n;
const curve = getAddress(HARNESS_LAUNCH.curve);

test('curve buy and sell: calldata is the contract call, value carries the ETH, the user is the recipient', () => {
  const buy = buildCurveBuy({ curve, quoteIn: TRADE_FEE.buy.traderEth, minTokensOut: GUARD_TRACE.net, deadline, recipient: user });
  assert.equal(buy.to, curve);
  assert.equal(buy.value, TRADE_FEE.buy.traderEth);
  assert.deepEqual(decodeFunctionData({ abi: moonaCurveAbi, data: buy.data }), { functionName: 'buy', args: [GUARD_TRACE.net, deadline, user] });
  const sell = buildCurveSell({ curve, tokensIn: TRADE_FEE.sell.tokens, minQuoteOut: TRADE_FEE.sell.traderEth, deadline, recipient: user });
  assert.equal(sell.value, 0n);
  assert.deepEqual(decodeFunctionData({ abi: moonaCurveAbi, data: sell.data }), { functionName: 'sell', args: [TRADE_FEE.sell.tokens, TRADE_FEE.sell.traderEth, deadline, user] });
  const approve = buildApprove(HARNESS_LAUNCH.token, curve, TRADE_FEE.sell.tokens, 'approve');
  assert.deepEqual(decodeFunctionData({ abi: moonaTokenAbi, data: approve.data }), { functionName: 'approve', args: [curve, TRADE_FEE.sell.tokens] });
});

const poolKey = v4PoolKey({ token: REAL.token, hook: REAL.hook, fee: REAL.fee, tickSpacing: REAL.tickSpacing });
const routerAbi = [{ type: 'function', name: 'execute', stateMutability: 'payable', inputs: [{ name: 'commands', type: 'bytes' }, { name: 'inputs', type: 'bytes[]' }, { name: 'deadline', type: 'uint256' }], outputs: [] }] as const;

function decodeSwap(data: Hex) {
  const call = decodeFunctionData({ abi: routerAbi, data });
  const [commands, inputs, expiry] = call.args;
  const [actions, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], inputs[0] as Hex);
  const [swap] = decodeAbiParameters([v4PoolKeyAbiType, { type: 'bool' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'bytes' }], params[0] as Hex);
  const [, zeroForOne, amountIn, minOut, minHopPriceX36, hookData] = decodeAbiParameters([v4PoolKeyAbiType, { type: 'bool' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'bytes' }], params[0] as Hex);
  const pair = (hex: Hex) => decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], hex);
  return { commands, expiry, actions, key: swap, zeroForOne, amountIn, minOut, minHopPriceX36, hookData, second: pair(params[1] as Hex), third: pair(params[2] as Hex) };
}

test('Universal Router v4 buy: command 0x10, actions 06 0c 0f, native in, token out, ETH sent as value', () => {
  const call = encodeExactInputSingle({ universalRouter, poolKey, side: 'buy', amountIn: TRADE_FEE.buy.traderEth, minimumOut: GUARD_TRACE.net, deadline });
  assert.equal(call.to, universalRouter);
  assert.equal(call.value, TRADE_FEE.buy.traderEth);
  const decoded = decodeSwap(call.data);
  assert.equal(decoded.commands, '0x10');
  assert.equal(decoded.expiry, deadline);
  assert.equal(decoded.actions, '0x060c0f');
  assert.equal(decoded.zeroForOne, true);
  assert.equal(decoded.amountIn, TRADE_FEE.buy.traderEth);
  assert.equal(decoded.minOut, GUARD_TRACE.net);
  assert.equal(decoded.minHopPriceX36, 0n, 'the six-field swap tuple, with the price-limit field at zero');
  assert.equal(decoded.hookData, '0x');
  assert.deepEqual(decoded.key, { currency0: zeroAddress, currency1: getAddress(REAL.token), fee: 0, tickSpacing: 200, hooks: getAddress(REAL.hook) });
  assert.deepEqual(decoded.second, [zeroAddress, TRADE_FEE.buy.traderEth], 'settle the native input');
  assert.deepEqual(decoded.third, [getAddress(REAL.token), GUARD_TRACE.net], 'take the token output');
});

test('Universal Router v4 sell: actions 06 0f 0c, token in, native out, no value', () => {
  const call = encodeExactInputSingle({ universalRouter, poolKey, side: 'sell', amountIn: TRADE_FEE.sell.tokens, minimumOut: TRADE_FEE.sell.traderEth, deadline });
  assert.equal(call.value, 0n);
  const decoded = decodeSwap(call.data);
  assert.equal(decoded.actions, '0x060f0c');
  assert.equal(decoded.zeroForOne, false);
  assert.deepEqual(decoded.second, [zeroAddress, TRADE_FEE.sell.traderEth], 'take the native output');
  assert.deepEqual(decoded.third, [getAddress(REAL.token), TRADE_FEE.sell.tokens], 'settle the token input');
});

test('a zero amount is refused rather than encoded', () => {
  assert.throws(() => encodeExactInputSingle({ universalRouter, poolKey, side: 'buy', amountIn: 0n, minimumOut: 1n, deadline }));
  assert.throws(() => encodeExactInputSingle({ universalRouter, poolKey, side: 'sell', amountIn: 1n, minimumOut: 0n, deadline }));
});

test('launch: a metadata-capable version calls launchAndAllocateWithMetadata, an older one launchAndAllocate; value is passed through', () => {
  const input = { name: HARNESS_LAUNCH.name, symbol: HARNESS_LAUNCH.symbol, metadataURI: 'ipfs://example', metadataHash: keccak256(toBytes('document')), creatorTaxBps: 0n, allocationBps: 0n, userSalt: keccak256(toBytes('salt')) } as const;
  const factory = getAddress('0x00000000000000000000000000000000000000f0');
  const withMetadata = buildLaunch({ factory, metadataURI: true } as MoonaVersion, input, TRADE_FEE.buy.traderEth);
  assert.equal(withMetadata.to, factory);
  assert.equal(withMetadata.value, TRADE_FEE.buy.traderEth);
  assert.equal(decodeFunctionData({ abi: moonaFactoryAbi, data: withMetadata.data }).functionName, 'launchAndAllocateWithMetadata');
  const legacy = buildLaunch({ factory } as MoonaVersion, input, 0n);
  assert.equal(decodeFunctionData({ abi: moonaFactoryAbi, data: legacy.data }).functionName, 'launchAndAllocate');
});
