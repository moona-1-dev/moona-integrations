/**
 * Check, build and simulate `MoonaIntentRouter.executeSell(intent, signature, curve, bridgeFee)` for ONE caller, from a signed Base
 * SELL intent. One read-decide-simulate pass; nothing is sent. Also prints the seller's own cancellation call.
 *
 *   npm run example:execute-sell -- --intent-file intent.json --signature 0x<130 hex> --caller 0x.. --bridge-fee <wei> [--version <id>] [--deployment <id>]
 *
 * `intent.json` holds the eleven fields of the intent exactly as `09-base-sell-sign.ts` printed them in `typedData.message`
 * (addresses as 0x strings, amounts and the nonce as decimal strings). The signature is what the seller's wallet returned.
 *
 * Who may run it (`MoonaIntentRouter._preflight`): the executor in bits 96..255 of the signed nonce, or the seller. Nobody else, and
 * an unbound nonce (upper bits zero) means the seller only. Both are the caller's own Robinhood Chain gas: the V1 reward is zero and
 * nothing reimburses the caller. The caller also chooses `--bridge-fee`, the Across fee withheld from the proceeds: at most the
 * signed `maxBridgeFee`, and `floor - fee` must stay at or above the router's `bridgeFloor()`.
 *
 * Every check the router and the token make BEFORE the seller's tokens move is mirrored in `_shared/execution-rules.ts` and listed
 * here; the venue's own refusals (slippage against the signed floor, proceeds mismatch) are not predictable offline, which is why the
 * built call is also simulated with `eth_call` from the caller. A lapsed deadline or a refused call moves nothing: tokens move only
 * inside a successful `executeSell`.
 *
 * The curve is read from the token (`MoonaToken.curve()`) and authenticated by the router against the factory's own record.
 */
import fs from 'node:fs';
import { encodeFunctionData, isAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaIntentRouterAbi } from '../abis/MoonaIntentRouter.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { sellIntentTypes, SELL_INTENT_DOMAIN_NAME, SELL_INTENT_DOMAIN_VERSION, nonceExecutor, type SellIntentMessage } from './09-base-sell-sign.ts';
import { assertChain, createClient } from './_shared/client.ts';
import {
  bindingFloor, invalidationFor, sellExecutionViolations, sellReturnWorstCase, sellSubmitter, type SellExecutionFacts, type SellViolation,
} from './_shared/execution-rules.ts';
import { requireCaller, requireVersionField, selectMarketVersion, simulate, type SimulationClient, type SimulationResult } from './_shared/execution-io.ts';
import { requireUint, selectIngressDeployment, type PreparedTx } from './_shared/ingress-cli.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, requireVersions } from './_shared/registry.ts';

const FIELDS = ['seller', 'token', 'tokensIn', 'minQuoteOutCurve', 'minQuoteOutPool', 'maxBridgeFee', 'marketChainId', 'payoutChainId', 'router', 'nonce', 'deadline'] as const;
const ADDRESS_FIELDS = new Set(['seller', 'token', 'router']);

/** Reads the intent file: every one of the eleven fields, nothing else, addresses and unsigned integers strictly typed. */
export function parseSellIntent(value: unknown): SellIntentMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the intent must be a JSON object');
  const record = value as Record<string, unknown>;
  const extra = Object.keys(record).filter((key) => !(FIELDS as readonly string[]).includes(key));
  if (extra.length) throw new Error(`unknown intent field(s): ${extra.join(', ')}`);
  const out: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const raw = record[field];
    if (ADDRESS_FIELDS.has(field)) {
      if (typeof raw !== 'string' || !isAddress(raw, { strict: false })) throw new Error(`intent.${field} must be an address`);
      out[field] = raw;
    } else {
      if ((typeof raw !== 'string' && typeof raw !== 'number') || !/^\d+$/.test(String(raw))) throw new Error(`intent.${field} must be an unsigned integer (a decimal string)`);
      out[field] = BigInt(String(raw));
    }
  }
  return out as unknown as SellIntentMessage;
}

export function requireSignature(value: string | undefined): Hex {
  if (!value || !/^0x[0-9a-fA-F]{130}$/.test(value)) throw new Error('--signature must be a 65-byte ECDSA signature (0x + 130 hex): the contracts accept plain ECDSA and nothing else');
  return value as Hex;
}

/** The signer under the Base-scoped domain, or null when the signature does not recover one. */
export async function recoverSigner(anchor: Address, intent: SellIntentMessage, signature: Hex): Promise<Address | null> {
  try {
    return await recoverTypedDataAddress({
      domain: { name: SELL_INTENT_DOMAIN_NAME, version: SELL_INTENT_DOMAIN_VERSION, chainId: INGRESS_CHAIN_ID, verifyingContract: anchor },
      types: sellIntentTypes, primaryType: 'SellIntent', message: intent, signature,
    });
  } catch {
    return null;
  }
}

export function executeSellCall(router: Address, intent: SellIntentMessage, signature: Hex, curve: Address, bridgeFee: bigint): PreparedTx {
  return {
    label: 'MoonaIntentRouter.executeSell', to: router, value: 0n,
    data: encodeFunctionData({ abi: moonaIntentRouterAbi, functionName: 'executeSell', args: [intent, signature, curve, bridgeFee] }),
  };
}

/** The seller's early cancellation of exactly this intent: a Robinhood Chain transaction, only ever the sender's own nonces. */
export function cancelCall(token: Address, nonce: bigint): PreparedTx {
  const { word, mask } = invalidationFor(nonce);
  return {
    label: 'MoonaToken.invalidateSellIntentNonces', to: token, value: 0n,
    data: encodeFunctionData({ abi: moonaTokenAbi, functionName: 'invalidateSellIntentNonces', args: [word, mask] }),
  };
}

export interface SellReader {
  getChainId(): Promise<number>;
  getBlock(args: { blockTag: 'latest' }): Promise<{ readonly timestamp: bigint }>;
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
}

export interface SellReport {
  readonly submitter: 'seller' | 'bound-executor' | null;
  readonly boundExecutor: Address;
  readonly violations: readonly SellViolation[];
  readonly graduated: boolean;
  readonly bindingFloor: bigint;
  readonly worstCaseDeliveredOnBase: bigint;
  readonly executeSell: PreparedTx;
  readonly simulation: SimulationResult | null;
  readonly sellerCancellation: PreparedTx;
}

/** Read, mirror the pre-custody checks, build and (when they pass) simulate. */
export async function checkExecuteSell(input: {
  readonly reader: SellReader; readonly simulator: SimulationClient; readonly factory: Address; readonly router: Address; readonly anchor: Address;
  readonly intent: SellIntentMessage; readonly signature: Hex; readonly caller: Address; readonly bridgeFee: bigint;
}): Promise<SellReport> {
  const { reader, intent } = input;
  const read = (address: Address, abi: readonly unknown[], functionName: string, args?: readonly unknown[]) =>
    reader.readContract({ address, abi, functionName, ...(args ? { args } : {}) });
  const curve = (await read(intent.token, moonaTokenAbi, 'curve')) as Address;
  const [chainId, block, payout, bridgeFloor, tokenRouter, launch, graduated, nonceUsed, sellerBalance, signer] = await Promise.all([
    reader.getChainId(), reader.getBlock({ blockTag: 'latest' }),
    read(input.router, moonaIntentRouterAbi, 'payoutChainId'), read(input.router, moonaIntentRouterAbi, 'bridgeFloor'),
    read(intent.token, moonaTokenAbi, 'intentRouter'), read(input.factory, moonaFactoryAbi, 'launchOf', [curve]),
    read(curve, moonaCurveAbi, 'graduated'), read(intent.token, moonaTokenAbi, 'sellIntentNonceUsed', [intent.seller, intent.nonce]),
    read(intent.token, moonaTokenAbi, 'balanceOf', [intent.seller]), recoverSigner(input.anchor, intent, input.signature),
  ]);
  const launchRecord = launch as { exists: boolean; token: Address };
  const facts: SellExecutionFacts = {
    caller: input.caller, intent, bridgeFee: input.bridgeFee, chainId: BigInt(chainId), now: block.timestamp, router: input.router,
    routerPayoutChainId: payout as bigint, bridgeFloor: bridgeFloor as bigint, tokenRouter: tokenRouter as Address,
    launch: { exists: launchRecord.exists, token: launchRecord.token }, recoveredSigner: signer, graduated: graduated as boolean,
    nonceUsed: nonceUsed as boolean, sellerBalance: sellerBalance as bigint,
  };
  const violations = sellExecutionViolations(facts);
  const call = executeSellCall(input.router, intent, input.signature, curve, input.bridgeFee);
  return {
    submitter: sellSubmitter(input.caller, intent), boundExecutor: nonceExecutor(intent.nonce), violations, graduated: facts.graduated,
    bindingFloor: bindingFloor(intent, facts.graduated), worstCaseDeliveredOnBase: sellReturnWorstCase(intent, facts.graduated),
    executeSell: call, simulation: violations.length === 0 ? await simulate(input.simulator, input.caller, call) : null,
    sellerCancellation: cancelCall(intent.token, intent.nonce),
  };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const market = loadRegistry(MARKET_CHAIN_ID);
  const version = selectMarketVersion(requireVersions(market), flags.get('version'));
  const router = requireVersionField(version, 'intentRouter');
  const anchor = version.intentAnchor ?? selectIngressDeployment(loadRegistry(INGRESS_CHAIN_ID), flags.get('deployment')).intentAnchor;
  if (!anchor) throw new Error('the registry lists no intentAnchor for this version or ingress deployment');
  const file = flags.get('intent-file');
  if (!file) throw new Error('--intent-file <path to the signed intent as JSON> is required');
  const intent = parseSellIntent(JSON.parse(fs.readFileSync(file, 'utf8')));
  const client = createClient(market);
  await assertChain(client, market);
  const report = await checkExecuteSell({
    reader: client as unknown as SellReader, simulator: client as unknown as SimulationClient, factory: version.factory, router, anchor, intent,
    signature: requireSignature(flags.get('signature')), caller: requireCaller(flags.get('caller')), bridgeFee: requireUint('bridge-fee', flags.get('bridge-fee')),
  });
  console.log(json({
    ...report,
    note: 'Nothing was sent. Only the bound executor or the seller can send executeSell, from their own Robinhood Chain gas, and nothing reimburses them. If the deadline lapses the intent can never execute and no tokens have moved. sellerCancellation is a Robinhood Chain transaction only the seller can send.',
  }));
}

runMain(import.meta.url, main);
