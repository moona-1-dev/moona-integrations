/**
 * A SellIntent test vector for the offline tests of `examples/09-base-sell-sign.ts`.
 *
 * ORIGIN, stated plainly: the protocol's own tests pin no hex digest of a SellIntent (they rebuild the digest from the Solidity
 * definition inside the test). This vector therefore is NOT transcribed from a protocol test. It was computed here, twice and
 * independently of viem's typed-data hashing, from the definition in the protocol's `MoonaSellIntent.sol` (the type string, the
 * domain type string, `abi.encode` of the fields, `keccak256(0x1901 || separator || structHash)`), with Foundry's `cast keccak` and
 * `cast abi-encode`. The signature was produced by `cast wallet sign --data` (a separate EIP-712 implementation) with the first
 * default account of local development nodes. No key is stored in this repository: the tests check that signature by recovering the
 * seller from the digest, and sign with keys generated at test time.
 *
 * Everything else is a placeholder: the token, router, anchor and executor addresses, and every amount.
 */
import type { Address, Hex } from 'viem';

export const SELL_INTENT_VECTOR = {
  input: {
    seller: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address,
    token: '0x00000000000000000000000000000000000000d1' as Address,
    tokensIn: 1_000_000_000_000_000_000_000n,
    minQuoteOutCurve: 2_000_000_000_000_000n,
    minQuoteOutPool: 1_900_000_000_000_000n,
    maxBridgeFee: 100_000_000_000_000n,
    executor: '0x00000000000000000000000000000000000000f6' as Address,
    nonceCounter: 3n,
    deadline: 1_800_000_000n,
    router: '0x00000000000000000000000000000000000000e4' as Address,
    anchor: '0x00000000000000000000000000000000000000a5' as Address,
    marketChainId: 4663,
    payoutChainId: 8453,
    /** Not part of the digest: the clock and router reads the builder checks against. */
    marketNow: 1_700_000_000n,
    routerPayoutChainId: 8453n,
    bridgeFloor: 1_000_000_000_000n,
  },
  typeHash: '0xce0eb1faf8a2e4e7afe93709db35dce43b46070b49ff7352587c9eb132568b90' as Hex,
  nonce: 19_490_127_978_509_027_048_011_811_782_659n,
  domainSeparator: '0x54232f96bb315aec772fda89a76a5d77c1325aea73f5954f756ca1cb02751465' as Hex,
  structHash: '0x9ecfb39229760ec0b50dc97716b34b7cf0230e4c3da38c91afa5471d75c05d20' as Hex,
  digest: '0xb72c70d18734921c7837df5bbc81c74fbee89a868619d6ca9adbc14c47eb4684' as Hex,
  signature: '0xe66d3805238a352e31514fd083fbae4ea351a00acc6eb36d02e72da4dd9fc87d203a61972df0be1fe13f683853bd7ba7d36af5a409599151f50eeecbbecdbd481b' as Hex,
} as const;
