/**
 * Build the EIP-712 `SellIntent` a Base wallet signs to sell a MOONA token from Base, and optionally sign it with a throwaway key
 * for local testing. Nothing is ever submitted: a signed intent is settled on Robinhood Chain by the executor its nonce names,
 * or by the seller (`MoonaIntentRouter.executeSell`), and this example has no part in that.
 *
 *   npm run example:base-sell -- --seller 0x.. --token 0x.. --tokens-in <base units> \
 *     --min-out-curve <wei> --min-out-pool <wei> --max-bridge-fee <wei> --executor 0x.. \
 *     [--deployment <id>] [--deadline-seconds 300] [--max-nonce-scan 32] [--sign-env <ENV_VAR_HOLDING_A_TEST_KEY>]
 *
 * It prints `{ domain, types, primaryType, message }` for a wallet's `signTypedData` (EIP-712 / `eth_signTypedData_v4`), the digest, and
 * the nonce. The domain is Base-scoped: name `MoonaIntentAnchor`, version `1`, chain id 8453, verifying contract the Base anchor of the
 * market version (so a wallet connected to Base will sign it). The Robinhood Chain contracts verify against the same constant separator.
 *
 * Every input is a public chain read or an explicit input:
 *   - `router` and `anchor` come from the registry (the market version's `intentRouter`, the ingress deployment's `intentAnchor`) and
 *     are checked against the chain: `router.intentAnchor()`, `router.payoutChainId()`, `token.intentRouter()`, and the domain
 *     separators of the anchor, router and token against the one computed here;
 *   - the nonce is `executor << 96 | n`, with `n` the first unused value of a public scan of `MoonaToken.sellIntentNonceUsed(seller, nonce)`;
 *   - the deadline is Robinhood Chain's latest block time plus `--deadline-seconds` (300 s is the MOONA app's own short life: a default
 *     of policy, not a contract rule; the contracts accept any deadline not yet passed, inclusive);
 *   - the floors (`--min-out-curve` before graduation, `--min-out-pool` after) come from a public quote on Robinhood Chain
 *     (`previewSell`, or the V4 Quoter; see `03-quote-and-build.ts`) cut by your own slippage; `--max-bridge-fee` is your ceiling on the
 *     Across fee, in wei of proceeds. The Across fee itself is chosen by whoever executes, within your ceiling.
 *
 * THE EXECUTOR is an explicit input. MOONA's executor address is not published (it is not in the registry), so there is none to
 * read. The nonce binds it: only that address, or the seller, can execute the signed sale, and a signed intent with no executor
 * bound could only be executed by the seller. This example requires one (a policy of the MOONA app, not a contract rule).
 *
 * Signing is for local testing only: `--sign-env NAME` reads a private key from the environment variable NAME. Use a throwaway key, never
 * a wallet that holds value. The signature is checked to recover the seller (the contracts accept plain ECDSA and nothing else, never
 * ERC-1271). Without `--sign-env` nothing is signed.
 */
import {
  encodeAbiParameters, getAddress, hashTypedData, isAddressEqual, keccak256, maxUint256, recoverTypedDataAddress,
  toBytes, zeroAddress, type Address, type Hash, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { moonaIntentAnchorAbi } from '../abis/MoonaIntentAnchor.ts';
import { moonaIntentRouterAbi } from '../abis/MoonaIntentRouter.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { requireAddress, requireExecutor, requireUint, selectIngressDeployment } from './_shared/ingress-cli.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, requireVersions } from './_shared/registry.ts';

/** `MoonaSellIntent.SellIntent`, field for field and in Solidity order: the type string is hashed, so order and types are the signature. */
export const sellIntentTypes = {
  SellIntent: [
    { name: 'seller', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'tokensIn', type: 'uint256' },
    { name: 'minQuoteOutCurve', type: 'uint256' },
    { name: 'minQuoteOutPool', type: 'uint256' },
    { name: 'maxBridgeFee', type: 'uint256' },
    { name: 'marketChainId', type: 'uint256' },
    { name: 'payoutChainId', type: 'uint256' },
    { name: 'router', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

const MARKET_CHAIN_ID_BIG = BigInt(MARKET_CHAIN_ID);

export const SELL_INTENT_DOMAIN_NAME = 'MoonaIntentAnchor';
export const SELL_INTENT_DOMAIN_VERSION = '1';
/** The executor sits in bits 96..255 of the nonce (`MoonaIntentRouter.EXECUTOR_NONCE_SHIFT`). */
export const EXECUTOR_NONCE_SHIFT = 96n;
/** The MOONA app's own short life for a signed intent, in seconds: policy, not a contract rule. */
export const DEFAULT_DEADLINE_SECONDS = 300;

export interface SellIntentMessage {
  readonly seller: Address;
  readonly token: Address;
  readonly tokensIn: bigint;
  readonly minQuoteOutCurve: bigint;
  readonly minQuoteOutPool: bigint;
  readonly maxBridgeFee: bigint;
  readonly marketChainId: bigint;
  readonly payoutChainId: bigint;
  readonly router: Address;
  readonly nonce: bigint;
  readonly deadline: bigint;
}

export interface SellIntentTypedData {
  readonly domain: { readonly name: typeof SELL_INTENT_DOMAIN_NAME; readonly version: typeof SELL_INTENT_DOMAIN_VERSION; readonly chainId: number; readonly verifyingContract: Address };
  readonly types: typeof sellIntentTypes;
  readonly primaryType: 'SellIntent';
  readonly message: SellIntentMessage;
}

/** `executor << 96 | n`. `n` must fit in the low 96 bits, or it would overwrite the executor. */
export function sellNonce(executor: Address, n: bigint): bigint {
  if (n < 0n || n >= 1n << EXECUTOR_NONCE_SHIFT) throw new Error('the nonce counter must fit in 96 bits');
  return (BigInt(executor) << EXECUTOR_NONCE_SHIFT) | n;
}

/** The executor a nonce binds: bits 96..255, as `MoonaIntentRouter._preflight` reads them. */
export function nonceExecutor(nonce: bigint): Address {
  return getAddress(`0x${(nonce >> EXECUTOR_NONCE_SHIFT).toString(16).padStart(40, '0')}`);
}

/**
 * The first unused `n` for this executor's nonce space, by a bounded scan of `MoonaToken.sellIntentNonceUsed(seller, nonce)` from
 * `n = 0`. Exhausting the bound throws instead of guessing outside the range read. A competing transaction may still consume the
 * chosen nonce before it executes; the token is authoritative.
 */
export async function firstUnusedNonce(used: (nonce: bigint) => Promise<boolean>, executor: Address, maxScan: number): Promise<bigint> {
  if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 4_096) throw new Error('--max-nonce-scan must be 1 to 4096');
  for (let n = 0n; n < BigInt(maxScan); n += 1n) {
    const nonce = sellNonce(executor, n);
    if (!(await used(nonce))) return nonce;
  }
  throw new Error(`no unused nonce among the first ${maxScan} of this executor's nonce space for this seller`);
}

/** The domain separator the token and router store: `keccak256(abi.encode(EIP712DOMAIN_TYPEHASH, name, version, chainId, anchor))`. */
export function sellIntentDomainSeparator(chainId: number, anchor: Address): Hash {
  return keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
    [
      keccak256(toBytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),
      keccak256(toBytes(SELL_INTENT_DOMAIN_NAME)), keccak256(toBytes(SELL_INTENT_DOMAIN_VERSION)), BigInt(chainId), anchor,
    ],
  ));
}

export interface SellIntentInput {
  readonly seller: Address;
  readonly token: Address;
  readonly tokensIn: bigint;
  readonly minQuoteOutCurve: bigint;
  readonly minQuoteOutPool: bigint;
  readonly maxBridgeFee: bigint;
  readonly executor: Address;
  /** `n` of the nonce `executor << 96 | n`. */
  readonly nonceCounter: bigint;
  readonly deadline: bigint;
  /** `MoonaIntentRouter` of the market version, and the Base `MoonaIntentAnchor` (the registry's, checked against the chain). */
  readonly router: Address;
  readonly anchor: Address;
  readonly marketChainId: number;
  readonly payoutChainId: number;
  /** Robinhood Chain's latest block timestamp: the clock the token and router judge the deadline by. */
  readonly marketNow: bigint;
  /** `router.payoutChainId()` and `router.bridgeFloor()`, read from the chain. */
  readonly routerPayoutChainId: bigint;
  readonly bridgeFloor: bigint;
  /** `token.balanceOf(seller)` on Robinhood Chain, when known. */
  readonly sellerBalance?: bigint;
  /** `token.sellIntentNonceUsed(seller, nonce)`, when known. */
  readonly nonceUsed?: boolean;
}

/**
 * Every term the contracts would refuse, each with the rule it mirrors (`MoonaToken.transferWithSellAuthorization`,
 * `MoonaIntentRouter._preflight`, `MoonaSellIntent.isSignedBy`). A signed intent that breaks one is never executed.
 * Returns the violations (empty when none).
 */
export function sellIntentViolations(i: SellIntentInput): string[] {
  const out: string[] = [];
  if (isAddressEqual(i.seller, zeroAddress)) out.push('MoonaSellIntent.isSignedBy: the seller must not be the zero address');
  if (isAddressEqual(i.token, zeroAddress)) out.push('MoonaToken.transferWithSellAuthorization: intent.token must be the token contract itself (IntentWrongToken)');
  if (i.tokensIn === 0n) out.push('MoonaToken.transferWithSellAuthorization: tokensIn must not be zero (IntentZeroAmount)');
  if (BigInt(i.marketChainId) !== MARKET_CHAIN_ID_BIG) out.push(`MoonaToken.transferWithSellAuthorization and MoonaIntentRouter: marketChainId must be the chain the sale executes on, ${MARKET_CHAIN_ID_BIG} (IntentWrongChain, WrongMarketChain)`);
  if (BigInt(i.payoutChainId) !== i.routerPayoutChainId) out.push(`MoonaIntentRouter: payoutChainId must equal the router's payoutChainId() (${i.routerPayoutChainId}) (WrongPayoutChain)`);
  if (isAddressEqual(i.router, zeroAddress)) out.push('MoonaIntentRouter: router must be the version\'s intent router (WrongRouter, IntentWrongRouter)');
  if (i.deadline < i.marketNow) out.push('MoonaIntentRouter and MoonaToken: the deadline is already past on Robinhood Chain (Expired, IntentExpired: valid while block.timestamp <= deadline)');
  if (i.deadline > maxUint256) out.push('the deadline does not fit uint256');
  if (isAddressEqual(i.executor, zeroAddress)) out.push('example policy: an executor is required; with zero upper nonce bits only the seller can execute the intent (MoonaIntentRouter._preflight, WrongExecutor)');
  if (i.nonceCounter < 0n || i.nonceCounter >= 1n << EXECUTOR_NONCE_SHIFT) out.push('the nonce counter must fit in 96 bits so that the executor in bits 96..255 is not overwritten (MoonaIntentRouter.EXECUTOR_NONCE_SHIFT)');
  if (i.nonceUsed === true) out.push('MoonaToken.transferWithSellAuthorization: this nonce is already used or invalidated for the seller (IntentUsed)');
  const smaller = i.minQuoteOutCurve < i.minQuoteOutPool ? i.minQuoteOutCurve : i.minQuoteOutPool;
  if (smaller < i.bridgeFloor) {
    out.push(`MoonaIntentRouter._preflight: minQuoteOut - bridgeFee must be at least the router's bridgeFloor() (${i.bridgeFloor}) whichever venue executes; a floor below it reverts at any bridgeFee (BelowBridgeMinimum)`);
  }
  if (i.sellerBalance !== undefined && i.sellerBalance < i.tokensIn) out.push('MoonaToken.transferWithSellAuthorization: the seller holds fewer tokens than tokensIn on Robinhood Chain (the transfer reverts)');
  return out;
}

export class SellIntentRuleError extends Error {
  readonly violations: readonly string[];
  constructor(violations: readonly string[]) {
    super(`refusing to build: the contracts would refuse this intent:\n  - ${violations.join('\n  - ')}`);
    this.name = 'SellIntentRuleError';
    this.violations = violations;
  }
}

/** The typed data for a wallet's `signTypedData`, its digest and its nonce. Refuses what the contracts would refuse. */
export function buildSellIntent(input: SellIntentInput): { readonly typedData: SellIntentTypedData; readonly digest: Hash; readonly nonce: bigint } {
  const violations = sellIntentViolations(input);
  if (violations.length) throw new SellIntentRuleError(violations);
  const nonce = sellNonce(input.executor, input.nonceCounter);
  const typedData: SellIntentTypedData = {
    domain: { name: SELL_INTENT_DOMAIN_NAME, version: SELL_INTENT_DOMAIN_VERSION, chainId: input.payoutChainId, verifyingContract: input.anchor },
    types: sellIntentTypes,
    primaryType: 'SellIntent',
    message: {
      seller: input.seller, token: input.token, tokensIn: input.tokensIn, minQuoteOutCurve: input.minQuoteOutCurve, minQuoteOutPool: input.minQuoteOutPool,
      maxBridgeFee: input.maxBridgeFee, marketChainId: BigInt(input.marketChainId), payoutChainId: BigInt(input.payoutChainId), router: input.router,
      nonce, deadline: input.deadline,
    },
  };
  return { typedData, digest: hashTypedData(typedData), nonce };
}

/** Signs with a key you supply (a throwaway test key), and proves the signature recovers the seller. Never submits. */
export async function signSellIntent(typedData: SellIntentTypedData, privateKey: Hex): Promise<Hex> {
  const account = privateKeyToAccount(privateKey);
  if (!isAddressEqual(account.address, typedData.message.seller)) throw new Error('the key does not belong to the seller: the contracts recover the signer and require it to equal the seller');
  const signature = await account.signTypedData(typedData);
  const recovered = await recoverTypedDataAddress({ ...typedData, signature });
  if (!isAddressEqual(recovered, typedData.message.seller)) throw new Error('the signature does not recover the seller');
  return signature;
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const base = loadRegistry(INGRESS_CHAIN_ID);
  const deployment = selectIngressDeployment(base, flags.get('deployment'));
  const market = loadRegistry(MARKET_CHAIN_ID);
  const version = requireVersions(market).find((candidate) => candidate.id === deployment.marketVersionId);
  if (!version?.intentRouter) throw new Error(`registry/${MARKET_CHAIN_ID}.json lists no market version "${deployment.marketVersionId}" with an intentRouter`);
  const anchor = deployment.intentAnchor;
  if (!anchor) throw new Error(`the ingress deployment "${deployment.id}" lists no intentAnchor`);
  if (version.intentAnchor && !isAddressEqual(version.intentAnchor, anchor)) throw new Error('the registry names two different intent anchors for this version');
  const router = version.intentRouter;

  const seller = requireAddress('seller', flags.get('seller'));
  const token = requireAddress('token', flags.get('token'));
  const executor = requireExecutor(flags.get('executor'));
  const baseClient = createClient(base);
  const marketClient = createClient(market);
  await Promise.all([assertChain(baseClient, base), assertChain(marketClient, market)]);

  // The deployment this signature is scoped to, proven against the chains before anything is signed.
  const expectedSeparator = sellIntentDomainSeparator(INGRESS_CHAIN_ID, anchor);
  const [anchorChainId, anchorSeparator, routerAnchor, routerPayout, bridgeFloor, routerSeparator, tokenRouter, tokenSeparator, block, balance, sellerCode] = await Promise.all([
    baseClient.readContract({ address: anchor, abi: moonaIntentAnchorAbi, functionName: 'domainChainId' }),
    baseClient.readContract({ address: anchor, abi: moonaIntentAnchorAbi, functionName: 'DOMAIN_SEPARATOR' }),
    marketClient.readContract({ address: router, abi: moonaIntentRouterAbi, functionName: 'intentAnchor' }),
    marketClient.readContract({ address: router, abi: moonaIntentRouterAbi, functionName: 'payoutChainId' }),
    marketClient.readContract({ address: router, abi: moonaIntentRouterAbi, functionName: 'bridgeFloor' }),
    marketClient.readContract({ address: router, abi: moonaIntentRouterAbi, functionName: 'intentDomainSeparator' }),
    marketClient.readContract({ address: token, abi: moonaTokenAbi, functionName: 'intentRouter' }),
    marketClient.readContract({ address: token, abi: moonaTokenAbi, functionName: 'intentDomainSeparator' }),
    marketClient.getBlock({ blockTag: 'latest' }),
    marketClient.readContract({ address: token, abi: moonaTokenAbi, functionName: 'balanceOf', args: [seller] }),
    baseClient.getBytecode({ address: seller }),
  ]);
  if (anchorChainId !== BigInt(INGRESS_CHAIN_ID) || anchorSeparator !== expectedSeparator || routerSeparator !== expectedSeparator || tokenSeparator !== expectedSeparator
    || !isAddressEqual(routerAnchor, anchor) || !isAddressEqual(tokenRouter, router)) {
    throw new Error('the registry\'s anchor and router do not match the chains\' domain separators, router, token and anchor: refusing to build');
  }
  const used = async (nonce: bigint) => marketClient.readContract({ address: token, abi: moonaTokenAbi, functionName: 'sellIntentNonceUsed', args: [seller, nonce] });
  const nonce = await firstUnusedNonce(used, executor, Number(flags.get('max-nonce-scan') ?? '32'));
  const nonceCounter = nonce & ((1n << EXECUTOR_NONCE_SHIFT) - 1n);
  const deadline = block.timestamp + BigInt(Number(flags.get('deadline-seconds') ?? DEFAULT_DEADLINE_SECONDS));

  const built = buildSellIntent({
    seller, token, tokensIn: requireUint('tokens-in', flags.get('tokens-in')), minQuoteOutCurve: requireUint('min-out-curve', flags.get('min-out-curve')),
    minQuoteOutPool: requireUint('min-out-pool', flags.get('min-out-pool')), maxBridgeFee: requireUint('max-bridge-fee', flags.get('max-bridge-fee')),
    executor, nonceCounter, deadline, router, anchor, marketChainId: MARKET_CHAIN_ID, payoutChainId: INGRESS_CHAIN_ID, marketNow: block.timestamp,
    routerPayoutChainId: routerPayout, bridgeFloor, sellerBalance: balance, nonceUsed: false,
  });

  // The contracts' own digest, read back: the anchor on Base and the token on Robinhood Chain hash the same intent.
  const onChain = await baseClient.readContract({ address: anchor, abi: moonaIntentAnchorAbi, functionName: 'hashSellIntent', args: [built.typedData.message] });
  if (onChain !== built.digest) throw new Error('the anchor\'s hashSellIntent differs from the locally computed digest: refusing to print typed data to sign');

  const notes: string[] = [];
  if (sellerCode && sellerCode !== '0x') {
    notes.push('The seller account has code on Base. The contracts accept only a plain ECDSA signature from the seller. MOONA\'s own app additionally refuses an EIP-7702-delegated seller unless the delegate is on its approved list (empty), because a delegate can block or redirect the Across payout to Base; an executor you run carries that risk itself.');
  }
  const signEnv = flags.get('sign-env');
  const signature = signEnv ? await signSellIntent(built.typedData, requireKey(signEnv)) : undefined;
  console.log(json({
    typedData: built.typedData, digest: built.digest, nonce: built.nonce, executorBoundByNonce: nonceExecutor(built.nonce),
    ...(signature ? { signature, signedWithTestKeyFromEnv: signEnv } : {}),
    note: 'Not submitted. The intent is settled on Robinhood Chain by the executor in the nonce, or by the seller, through MoonaIntentRouter.executeSell. It cannot be cancelled without a Robinhood Chain transaction (MoonaToken.invalidateSellIntentNonces) before its deadline.',
    notes,
  }));
}

function requireKey(name: string): Hex {
  const value = process.env[name];
  if (!value || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`environment variable ${name} must hold a 32-byte hex private key (a throwaway test key)`);
  return value as Hex;
}

runMain(import.meta.url, main);
