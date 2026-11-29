/**
 * The canonical native ETH/token Uniswap v4 pool's identity: its PoolKey, its id and its key fee, defined once so that
 * trading and indexing code can never hash or price a different pool for the same launch.
 */
import { encodeAbiParameters, isAddressEqual, keccak256, zeroAddress, type Address, type Hex } from 'viem';

export interface V4PoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}

/** v4-core's `PoolKey` as an ABI tuple: what `PoolIdLibrary.toId` hashes and the Universal Router's swap params carry. */
export const v4PoolKeyAbiType = { type: 'tuple', components: [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' },
  { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' },
] } as const;

/** The pool's id as the PoolManager logs it (`Swap.id`): `keccak256(abi.encode(poolKey))`, as `MoonaHook.poolId` computes it. */
export function v4PoolId(key: V4PoolKey): Hex {
  return keccak256(encodeAbiParameters([v4PoolKeyAbiType], [key]));
}

/** The native ETH/token PoolKey: native ETH sorts below every token, so it is always currency0. */
export function v4PoolKey(input: { token: Address; hook: Address; fee: number; tickSpacing: number }): V4PoolKey {
  if (isAddressEqual(input.token, zeroAddress) || isAddressEqual(input.hook, zeroAddress)) throw new Error('Invalid v4 pool address');
  if (!Number.isInteger(input.fee) || input.fee < 0 || input.fee > 0xffffff) throw new Error('Invalid v4 pool fee');
  if (!Number.isInteger(input.tickSpacing) || input.tickSpacing === 0 || input.tickSpacing < -8_388_608 || input.tickSpacing > 8_388_607) throw new Error('Invalid v4 tick spacing');
  return { currency0: zeroAddress, currency1: input.token, fee: input.fee, tickSpacing: input.tickSpacing, hooks: input.hook };
}

/**
 * v4-core's `Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG`, read from the hook ADDRESS (v4 encodes a hook's permissions in its low
 * 14 bits). Only the current `MoonaHook` (permission mask 0x38CC) carries it: it charges the launch's trading fee in native ETH
 * itself, so `MoonaGraduator` wrote the pool's LP fee as 0. A legacy hook (mask 0x30C4) lacks it, and its pool carries the
 * launch's rate as a static LP fee instead.
 */
export const BEFORE_SWAP_RETURNS_DELTA_FLAG = 1 << 3;
const HOOK_PERMISSION_MASK = (1n << 14n) - 1n;

/** True when the hook charges the launch's fee in ETH, so the pool's LP fee is 0. */
export function hookChargesTradingFee(hook: Address): boolean {
  return (BigInt(hook) & HOOK_PERMISSION_MASK & BigInt(BEFORE_SWAP_RETURNS_DELTA_FLAG)) !== 0n;
}

/** The launch's total trading-fee rate, pips (`(baseFeeBps + creatorTaxBps) * 100`), whoever charges it. */
export function v4LaunchFeePips(baseFeeBps: number, creatorTaxBps: number): number {
  return (baseFeeBps + creatorTaxBps) * 100;
}

/**
 * The fee field of a launch's PoolKey, pips, as `MoonaGraduator` wrote it for that version's hook: 0 with the ETH-fee hook
 * (the hook charges the rate in ETH), the launch's own rate with a legacy hook. Using the rate with an ETH-fee hook
 * hashes a pool that does not exist.
 */
export function v4PoolFee(input: { hook: Address; baseFeeBps: number; creatorTaxBps: number }): number {
  return hookChargesTradingFee(input.hook) ? 0 : v4LaunchFeePips(input.baseFeeBps, input.creatorTaxBps);
}
