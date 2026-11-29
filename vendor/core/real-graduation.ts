/**
 * One graduation through the deployed Robinhood Chain 4663 v4 PoolManager, recorded on a fork from a contract test
 * (`test_aRealGraduationSeedsTheDeployedPoolAndLeavesNothingBehind`, run with `forge test -vvvv`; recorded 2026-11-24
 * against the current hook): the pool key `beforeInitialize` received, the `Initialize` tick, the `ModifyLiquidityParams`
 * the locker sent and `MoonaGraduator.Graduated`. Nothing here is computed: every value is copied from the trace. Shared by
 * the locked-liquidity tests.
 *
 * The hook carries the permission mask 0x38CC (the ETH-fee hook, including BEFORE_ADD_LIQUIDITY, the locker-only liquidity
 * gate) and the key's fee is 0: the hook charges the launch's rate in ETH. The trace shows the gate admitting the locker's
 * one `beforeAddLiquidity`.
 * The economics (price, tick, range, liquidity, seed) are byte-identical to an earlier recording under a legacy hook (the
 * second constant below), whose only differences are the hook, the key's fee and therefore the pool id.
 */
export const REAL = {
  token: '0x03A6a84cD762D9707A21605b548aaaB891562aAb',
  hook: '0xA1000000000000000000000000000000000038Cc',
  fee: 0,
  tickSpacing: 200,
  poolId: '0x0a81dfd20c39f77ef5ab2ba844c6decbfb18316f5dbfd31aa31aaa894c362a36',
  sqrtPriceX96: 466_759_193_418_468_699_318_368_090_456_064n,
  initializeTick: 173_633,
  tickLower: -887_200,
  tickUpper: 887_200,
  liquidity: 24_743_582_965_269_683_523_945n,
  quoteSeeded: 4_199_999_999_999_999_996n,
  quoteDust: 4n,
  tokensSeeded: 145_772_594_752_186_635_472_232_847n,
} as const;

/**
 * The same graduation recorded under a legacy hook (mask 0x30C4): the launch's 1% rate was the key's static LP fee.
 * Copied from that trace; kept to pin the legacy rule.
 */
export const REAL_PRE_ADR_0047 = {
  token: REAL.token,
  hook: '0xA1000000000000000000000000000000000030c4',
  fee: 10_000,
  tickSpacing: REAL.tickSpacing,
  poolId: '0x98a9542fc53a7952219a203b2e42e04fbf367e6078e56535b9b86c091296acb2',
} as const;
