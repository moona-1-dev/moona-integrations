/**
 * Uniswap contracts MOONA does not own: minimal ABI fragments and the Universal Router calldata for one exact-input
 * swap against a graduated MOONA pool. Their addresses come from the registry's `external` block.
 *
 * Provenance: these mirror what MOONA's web app sends (action bytes 0x06 0x0c 0x0f, command 0x10, six-field swap tuple
 * with minHopPriceX36 0 and empty hookData, a four-field V4 Quoter call, a StateView getSlot0 read). The protocol
 * documents the layout as MOONA's working encoding, not a Uniswap specification; it was
 * exercised against a graduated pool on a local fork of Robinhood Chain (see docs/06-building-transactions.md).
 */
import { encodeAbiParameters, encodeFunctionData, zeroAddress, type Address, type Hex } from 'viem';
import { v4PoolKeyAbiType, type V4PoolKey } from '@moona/chain/v4-pool';

export const quoterAbi = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'poolKey', ...v4PoolKeyAbiType },
          { name: 'zeroForOne', type: 'bool' },
          { name: 'exactAmount', type: 'uint128' },
          { name: 'hookData', type: 'bytes' },
        ],
      },
    ],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'gasEstimate', type: 'uint256' },
    ],
  },
] as const;

export const stateViewAbi = [
  {
    type: 'function',
    name: 'getSlot0',
    stateMutability: 'view',
    inputs: [{ name: 'poolId', type: 'bytes32' }],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'protocolFee', type: 'uint24' },
      { name: 'lpFee', type: 'uint24' },
    ],
  },
] as const;

const universalRouterAbi = [
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'commands', type: 'bytes' },
      { name: 'inputs', type: 'bytes[]' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
] as const;

export const permit2Abi = [
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'token', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'token', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [
      { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' },
      { name: 'nonce', type: 'uint48' },
    ],
  },
] as const;

/** Universal Router V4 action bytes used by MOONA's route. */
export const V4_ACTION = { swapExactInSingle: '06', settleAll: '0c', takeAll: '0f' } as const;
const V4_SWAP_COMMAND: Hex = '0x10';

/** MOONA pools are native ETH (currency0) / token (currency1): a buy is zeroForOne, a sell is not. */
export const zeroForOne = (side: 'buy' | 'sell'): boolean => side === 'buy';

export interface RouterCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

/** One exact-input single swap through the Universal Router. A buy sends `amountIn` as value; a sell sends none. */
export function encodeExactInputSingle(input: {
  readonly universalRouter: Address;
  readonly poolKey: V4PoolKey;
  readonly side: 'buy' | 'sell';
  readonly amountIn: bigint;
  readonly minimumOut: bigint;
  readonly deadline: bigint;
}): RouterCall {
  if (input.amountIn <= 0n || input.minimumOut <= 0n) throw new Error('v4 amounts must be positive');
  const buy = input.side === 'buy';
  const actions = `0x${V4_ACTION.swapExactInSingle}${buy ? V4_ACTION.settleAll + V4_ACTION.takeAll : V4_ACTION.takeAll + V4_ACTION.settleAll}` as Hex;
  const swap = encodeAbiParameters(
    [v4PoolKeyAbiType, { type: 'bool' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'bytes' }],
    [input.poolKey, zeroForOne(input.side), input.amountIn, input.minimumOut, 0n, '0x'],
  );
  const token = input.poolKey.currency1;
  const settle = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], buy ? [zeroAddress, input.amountIn] : [token, input.amountIn]);
  const take = encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], buy ? [token, input.minimumOut] : [zeroAddress, input.minimumOut]);
  const inputBlob = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [actions, buy ? [swap, settle, take] : [swap, take, settle]]);
  return {
    to: input.universalRouter,
    data: encodeFunctionData({ abi: universalRouterAbi, functionName: 'execute', args: [V4_SWAP_COMMAND, [inputBlob], input.deadline] }),
    value: buy ? input.amountIn : 0n,
  };
}
