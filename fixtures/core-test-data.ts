/**
 * Values transcribed from the MOONA protocol's own tests, used by the offline tests. Nothing here is chosen by this
 * repository, and none of it is a record of a live market: the protocol's tests use these figures, labelled below with their
 * origin. The test files they come from are listed under `references` in provenance/manifest.json with their sha256, so a
 * change there is detected by `npm run sync:core -- --core <path> --check`.
 *
 * Whole files that could be copied are not transcribed: see vendor/core/real-graduation.ts (a graduation recorded from a
 * fork trace) and vendor/core/curve-math.json (the protocol's curve-math test vectors).
 *
 * Every address below is a placeholder, a zero address or a recorded value of a contract that exists only on a test fork;
 * none is a person's wallet.
 */
import type { Address, Hex } from 'viem';

/** Protocol test `trade-fee.test.ts`: post-graduation figures at a 1 % base fee and 2 % creator tax. */
export const TRADE_FEE = {
  /** The pool of vendor/core/real-graduation.ts `REAL`. */
  poolId: '0x0a81dfd20c39f77ef5ab2ba844c6decbfb18316f5dbfd31aa31aaa894c362a36' as Hex,
  trader: '0x00000000000000000000000000000000000000f4' as Address,
  blockNumber: 900n,
  timestamp: 1_700_009_000n,
  /** The Swap event's price after the fill, and the pool state it reports. */
  sqrtPriceX96: 466_712_988_832_574_274_479_951_468_876_984n,
  liquidity: 24_743_582_965_269_683_523_945n,
  tick: 173_631,
  /** Exact-input buy of 1 ETH: the pool receives 0.97, the trader pays 1.00. */
  buy: { poolEth: 970_000_000_000_000_000n, traderEth: 1_000_000_000_000_000_000n, baseFee: 10_000_000_000_000_000n, creatorTax: 20_000_000_000_000_000n, tokens: 9_000_000_000_000_000_000_000n },
  /** Exact-input sell with 0.5 ETH out of the pool: the trader receives 0.485. */
  sell: { poolEth: 500_000_000_000_000_000n, traderEth: 485_000_000_000_000_000n, baseFee: 5_000_000_000_000_000n, creatorTax: 10_000_000_000_000_000n, tokens: 4_000_000_000_000_000_000_000n },
} as const;

/** Protocol test `guard-window.test.ts`: figures from a real fork trace of the hook's fork test, to the wei. */
export const GUARD_TRACE = {
  gross: 14_430_058_304_694_307_566_607n,
  burned: 3_571_439_430_411_841_122_735n,
  net: 10_858_618_874_282_466_443_872n,
} as const;

/** Protocol test fixture `launch-fixture.ts`: the harness launch (placeholder addresses, no economics claimed). */
export const HARNESS_LAUNCH = {
  curve: '0x00000000000000000000000000000000000000c1' as Address,
  token: '0x00000000000000000000000000000000000000d1' as Address,
  vault: '0x00000000000000000000000000000000000000a1' as Address,
  zero: '0x0000000000000000000000000000000000000000' as Address,
  name: 'Harness',
  symbol: 'HARN',
} as const;

/** Protocol test `settlement.test.ts`: a request for 1,000 wei of principal whose Across deposit took 1,004 in. */
export const SETTLEMENT_SCENARIO = { principal: 1_000n, fundingInput: 1_004n, dustFill: 1n } as const;

/** A canonical ipfs CIDv1 URI used as an image reference by the protocol's tests (`ingress-plan.test.ts`). */
export const CANONICAL_IPFS_URI = 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy';

/**
 * Golden vectors of the cross-chain request encoding (version 2): two requests, one CREATE and one BUY, with the hashes the
 * protocol's Solidity library produces for them. Transcribed from the protocol's Solidity vector test
 * (`XchainCodecVector.t.sol`), which asserts them against the contract library itself, and restated in TypeScript by the
 * protocol's `codec.test.ts`. Every address is a placeholder.
 */
export const XCHAIN_GOLDEN = {
  create: {
    sourceChain: 8453n,
    ingress: '0x00000000000000000000000000000000000000a1' as Address,
    destinationChain: 4663n,
    receiver: '0x00000000000000000000000000000000000000b2' as Address,
    factory: '0x00000000000000000000000000000000000000c3' as Address,
    creator: '0x00000000000000000000000000000000000000d4' as Address,
    nonce: 7n,
    principal: 400_000_000_000_000n,
    executionBudget: 0n,
    executionReward: 0n,
    expiry: 1_800_000_000n,
    executor: '0x00000000000000000000000000000000000000f6' as Address,
    launch: {
      name: 'Golden',
      symbol: 'GLD',
      metadataURI: CANONICAL_IPFS_URI,
      /** keccak256(0x01) and keccak256(0x02) in the Solidity vector test. */
      metadataHash: '0x5fe7f977e71dba2ea1a68e21057beebb9be2ac30c6410aa38d4f3fbe41dcffd2' as Hex,
      creatorTaxBps: 100n,
      allocationBps: 200n,
      userSalt: '0xf2ee15ea639b73fa3db9b34a245bdfa015c260c598b211bf05a1ecc4b3e3b4f2' as Hex,
      anchorMetadata: true,
    },
    action: 1,
    refundTo: '0x00000000000000000000000000000000000000d4' as Address,
    buy: {
      token: '0x0000000000000000000000000000000000000000' as Address,
      minOut: 0n,
      recipient: '0x0000000000000000000000000000000000000000' as Address,
    },
  },
  buy: {
    nonce: 8n,
    principal: 50_000_000_000_000_000n,
    action: 2,
    buy: {
      token: '0x00000000000000000000000000000000000000e5' as Address,
      minOut: 123_456_789n,
      recipient: '0x00000000000000000000000000000000000000d4' as Address,
    },
  },
  domain: '0x2d84f7ace8de0f0a00cf698e5ab53e96181ffe71e67ed011547322fec9609a61' as Hex,
  createHashes: {
    paramsHash: '0xe87a9e97c380973dfb7a5dd75f4b37c40c65f2c65e1c3d9211d272d1c0d6647f' as Hex,
    commitment: '0x7ef9d3ca744efcb59082001ab16917bdaff2e0eeb964bb7f02da1c3f40436cbb' as Hex,
    /** keccak256 of the Across deposit message, of the AUTHORIZE (1) and of the CANCEL (2) LayerZero payload. */
    messageHash: '0x98c5c1da0e0d78256cf7ecc0780ff9ba3b612d944fdd21a4884e25b4985dac4c' as Hex,
    authorizeHash: '0x75b958c2e810463c4a89e584ef96be7fea929107f3b35eadb5f868e3839d83e0' as Hex,
    cancelHash: '0xb7d7e29f125bcd391c6cf9632932775d0d0c003c2f009e3bf959445e0fa8adf2' as Hex,
  },
  buyHashes: {
    paramsHash: '0x242963b9957adbe71a76b2d1c7d7ea3c421c70ef9321ce3481bca76d62d52bc5' as Hex,
    commitment: '0x483d1b24e22ce67db338c5b6a148a50b40b44e211d1779cd833635c2e382b27d' as Hex,
    messageHash: '0x83e474d54c2ac6853556051f5f9422865f33515b16022474150cf722feb26bae' as Hex,
    authorizeHash: '0x89cc3f02a6569c995437f3ccce8cff5859868694165be2e3049157a3a4c22513' as Hex,
    cancelHash: '0x449b00bcf7f6ed76cc4524c2c91f673f3e58f80cb6694f8eb5ec369ddfceeaf4' as Hex,
  },
} as const;
