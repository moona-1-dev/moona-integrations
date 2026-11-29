/**
 * Quote and build CREATE, BUY and SELL transactions. Nothing is signed or sent: each command prints
 * `{ label, to, data, value }` objects for your own wallet or signer.
 *
 *   npm run example:build -- buy  <curve> <eth amount>   [--slippage-bps 100] [--recipient 0x..] [--deadline-seconds 300]
 *   npm run example:build -- sell <curve> <token amount> [--slippage-bps 100] [--recipient 0x..] [--owner 0x..]
 *   npm run example:build -- create <name> <symbol> <metadataURI> <metadataHash> <creatorTaxBps> <allocationBps> <userSalt> [--creator 0x..]
 *
 * Before graduation a trade is `MoonaCurve.buy` / `sell`, priced by the curve's own `previewBuy` / `previewSell`
 * (MOONA ships no quote library: the contract is the quote). After graduation the curve reverts `CurveGraduated`
 * and the trade is a Uniswap v4 swap against the pool key stored in `MoonaLocker`, quoted by the V4 Quoter.
 *
 * Slippage and deadline are the caller's policy. The contracts take absolute `minOut` and `deadline`. The defaults here
 * (1 % and 300 s) are the MOONA web app's defaults, not protocol values.
 *
 * Native ETH is the quote asset on Robinhood Chain: no WETH is involved in a same-chain trade.
 */
import { decodeErrorResult, encodeFunctionData, getAddress, keccak256, parseEther, toBytes, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaLockerAbi } from '../abis/MoonaLocker.ts';
import { moonaTokenAbi } from '../abis/MoonaToken.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireExternal, requireVersions, type ChainRegistry, type MoonaVersion } from './_shared/registry.ts';
import { encodeExactInputSingle, permit2Abi, quoterAbi } from './_shared/v4-external.ts';
import { v4PoolId } from '@moona/chain/v4-pool';

/** The MOONA app's defaults; policy, not protocol. */
export const DEFAULT_SLIPPAGE_BPS = 100;
export const DEFAULT_DEADLINE_SECONDS = 300;
const BPS = 10_000n;

export interface PreparedTx {
  readonly label: string;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

/** `floor(quoted * (10000 - slippageBps) / 10000)`, the rule the MOONA app applies. Refuses a zero minimum. */
export function minimumOut(quotedOut: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) throw new Error('slippageBps must be an integer in [0, 10000)');
  if (quotedOut <= 0n) throw new Error('no executable output to protect');
  const minimum = (quotedOut * (BPS - BigInt(slippageBps))) / BPS;
  if (minimum === 0n) throw new Error('amount too small to protect with a nonzero minimum');
  return minimum;
}

export function buildCurveBuy(input: { curve: Address; quoteIn: bigint; minTokensOut: bigint; deadline: bigint; recipient: Address }): PreparedTx {
  return {
    label: 'MoonaCurve.buy',
    to: input.curve,
    data: encodeFunctionData({ abi: moonaCurveAbi, functionName: 'buy', args: [input.minTokensOut, input.deadline, input.recipient] }),
    value: input.quoteIn,
  };
}

export function buildCurveSell(input: { curve: Address; tokensIn: bigint; minQuoteOut: bigint; deadline: bigint; recipient: Address }): PreparedTx {
  return {
    label: 'MoonaCurve.sell',
    to: input.curve,
    data: encodeFunctionData({ abi: moonaCurveAbi, functionName: 'sell', args: [input.tokensIn, input.minQuoteOut, input.deadline, input.recipient] }),
    value: 0n,
  };
}

export function buildApprove(token: Address, spender: Address, amount: bigint, label: string): PreparedTx {
  return { label, to: token, data: encodeFunctionData({ abi: moonaTokenAbi, functionName: 'approve', args: [spender, amount] }), value: 0n };
}

export interface LaunchInput {
  readonly name: string;
  readonly symbol: string;
  readonly metadataURI: string;
  readonly metadataHash: Hex;
  readonly creatorTaxBps: bigint;
  readonly allocationBps: bigint;
  readonly userSalt: Hex;
}

/**
 * The launch call. A factory version that takes a metadata URI (registry `metadataURI: true`) uses
 * `launchAndAllocateWithMetadata`; one that does not has only `launchAndAllocate`. `msg.value` must be exactly
 * `creationFeeWei()` plus the Creator Buy's cost: neither a budget nor a maximum.
 */
export function buildLaunch(version: MoonaVersion, input: LaunchInput, value: bigint): PreparedTx {
  const data = version.metadataURI
    ? encodeFunctionData({
        abi: moonaFactoryAbi,
        functionName: 'launchAndAllocateWithMetadata',
        args: [input.name, input.symbol, input.metadataURI, input.metadataHash, input.creatorTaxBps, input.allocationBps, input.userSalt],
      })
    : encodeFunctionData({
        abi: moonaFactoryAbi,
        functionName: 'launchAndAllocate',
        args: [input.name, input.symbol, input.metadataHash, input.creatorTaxBps, input.allocationBps, input.userSalt],
      });
  return { label: version.metadataURI ? 'MoonaFactory.launchAndAllocateWithMetadata' : 'MoonaFactory.launchAndAllocate', to: version.factory, data, value };
}

/**
 * The exact cost of a Creator Buy, from the contract: simulate the launch with only the creation fee attached; the curve
 * refuses it with `AllocationPaymentNotExact(sent, required)` and `required` is the quote. The sender's balance is overridden
 * for the call so it need not hold the fee. The web app does the same.
 */
export async function quoteCreatorBuy(client: PublicClient, version: MoonaVersion, creationFeeWei: bigint, allocationBps: bigint, creator: Address): Promise<bigint> {
  if (allocationBps === 0n) return 0n;
  const data = encodeFunctionData({
    abi: moonaFactoryAbi,
    functionName: 'launchAndAllocate',
    args: ['quote probe', 'PROBE', keccak256(toBytes('quote probe')), 0n, allocationBps, keccak256(toBytes(`probe-${allocationBps}`))],
  });
  const call = { from: creator, to: version.factory, data, value: toHex(creationFeeWei) };
  try {
    await client.request({ method: 'eth_call', params: [call, 'latest', { [creator]: { balance: toHex(2n ** 100n) } }] } as never);
  } catch (error) {
    const revert = (error as { data?: unknown }).data;
    if (typeof revert === 'string' && revert.startsWith('0x')) {
      const decoded = decodeErrorResult({ abi: moonaCurveAbi, data: revert as Hex });
      if (decoded.errorName === 'AllocationPaymentNotExact') return decoded.args[1];
    }
  }
  throw new Error('the factory could not quote this Creator Buy from current chain state; do not guess the amount');
}

interface Context {
  readonly registry: ChainRegistry;
  readonly client: PublicClient;
  readonly versions: readonly MoonaVersion[];
  readonly deadline: bigint;
  readonly slippageBps: number;
}

async function context(flags: Map<string, string>): Promise<Context> {
  const registry = loadRegistry(MARKET_CHAIN_ID);
  const versions = requireVersions(registry);
  const client = createClient(registry);
  await assertChain(client, registry);
  const block = await client.getBlock({ blockTag: 'latest' });
  return {
    registry, client, versions,
    // The deadline is compared with block.timestamp: derive it from the chain, not the local clock.
    deadline: block.timestamp + BigInt(flags.get('deadline-seconds') ?? DEFAULT_DEADLINE_SECONDS),
    slippageBps: Number(flags.get('slippage-bps') ?? DEFAULT_SLIPPAGE_BPS),
  };
}

/** The pool key the locker stored at graduation: the authoritative key for a graduated token. */
async function poolKeyOf(ctx: Context, token: Address, version: MoonaVersion) {
  const position = await ctx.client.readContract({ address: version.locker, abi: moonaLockerAbi, functionName: 'positionOf', args: [token] });
  if (!position[3]) throw new Error('the locker holds no position for this token: it has not graduated');
  return position[0];
}

async function v4Quote(ctx: Context, poolKey: Awaited<ReturnType<typeof poolKeyOf>>, side: 'buy' | 'sell', amountIn: bigint): Promise<bigint> {
  const quoter = requireExternal(ctx.registry, 'v4Quoter');
  const { result } = await ctx.client.simulateContract({
    address: quoter, abi: quoterAbi, functionName: 'quoteExactInputSingle',
    args: [{ poolKey, zeroForOne: side === 'buy', exactAmount: amountIn, hookData: '0x' }],
  });
  return result[0];
}

async function curveOf(ctx: Context, curve: Address) {
  for (const version of ctx.versions) {
    const launch = await ctx.client.readContract({ address: version.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] });
    if (launch.exists) return { version, token: launch.token };
  }
  throw new Error(`${curve} is not a launch of any registered factory version`);
}

async function trade(side: 'buy' | 'sell', positional: string[], flags: Map<string, string>): Promise<PreparedTx[]> {
  const curve = getAddress(positional[0] ?? '');
  const amount = positional[1];
  if (!amount) throw new Error(`usage: 03-quote-and-build.ts ${side} <curve> <amount>`);
  const ctx = await context(flags);
  const { version, token } = await curveOf(ctx, curve);
  const owner = flags.get('owner');
  const recipientFlag = flags.get('recipient') ?? owner;
  if (!recipientFlag) throw new Error('pass --recipient <address>: the user who should receive the output (a router must name the user, see docs/06-building-transactions.md)');
  const recipient = getAddress(recipientFlag);
  const graduated = await ctx.client.readContract({ address: curve, abi: moonaCurveAbi, functionName: 'graduated' });
  const txs: PreparedTx[] = [];

  if (!graduated && side === 'buy') {
    const quoteIn = parseEther(amount);
    const [tokensOut, , refund, graduates] = await ctx.client.readContract({ address: curve, abi: moonaCurveAbi, functionName: 'previewBuy', args: [quoteIn] });
    // A buy that crosses the threshold is filled up to it; the excess comes back to msg.sender in the same transaction.
    console.error(`previewBuy: tokensOut ${tokensOut}, refund ${refund}, graduates ${graduates}`);
    txs.push(buildCurveBuy({ curve, quoteIn, minTokensOut: minimumOut(tokensOut, ctx.slippageBps), deadline: ctx.deadline, recipient }));
  } else if (!graduated) {
    const tokensIn = parseEther(amount);
    const [quoteOut] = await ctx.client.readContract({ address: curve, abi: moonaCurveAbi, functionName: 'previewSell', args: [tokensIn] });
    // The curve pulls the tokens with transferFrom: the seller must approve the CURVE first.
    txs.push(buildApprove(token, curve, tokensIn, 'MoonaToken.approve(curve)'));
    txs.push(buildCurveSell({ curve, tokensIn, minQuoteOut: minimumOut(quoteOut, ctx.slippageBps), deadline: ctx.deadline, recipient }));
  } else {
    const poolKey = await poolKeyOf(ctx, token, version);
    const universalRouter = requireExternal(ctx.registry, 'universalRouter');
    const amountIn = parseEther(amount);
    const out = await v4Quote(ctx, poolKey, side, amountIn);
    console.error(`v4 quote: pool ${v4PoolId(poolKey)}, output ${out} (already net of MOONA's ETH fee and of any guard burn at this block)`);
    if (side === 'sell') {
      const permit2 = requireExternal(ctx.registry, 'permit2');
      txs.push(buildApprove(token, permit2, amountIn, 'MoonaToken.approve(permit2)'));
      txs.push({ label: 'Permit2.approve(token, universalRouter)', to: permit2, value: 0n, data: encodeFunctionData({ abi: permit2Abi, functionName: 'approve', args: [token, universalRouter, amountIn, Number(ctx.deadline)] }) });
    }
    const call = encodeExactInputSingle({ universalRouter, poolKey, side, amountIn, minimumOut: minimumOut(out, ctx.slippageBps), deadline: ctx.deadline });
    txs.push({ label: `UniversalRouter.execute (v4 ${side})`, ...call });
  }
  return txs;
}

async function create(positional: string[], flags: Map<string, string>): Promise<PreparedTx[]> {
  const [name, symbol, metadataURI, metadataHash, creatorTaxBps, allocationBps, userSalt] = positional;
  if (!name || !symbol || !metadataURI || !metadataHash || creatorTaxBps === undefined || allocationBps === undefined || !userSalt) {
    throw new Error('usage: 03-quote-and-build.ts create <name> <symbol> <metadataURI> <metadataHash> <creatorTaxBps> <allocationBps> <userSalt> [--creator 0x..]');
  }
  const ctx = await context(flags);
  const version = [...ctx.versions].reverse().find((candidate) => candidate.status === 'active');
  if (!version) throw new Error('no active factory version accepts new launches');
  const creationFeeWei = await ctx.client.readContract({ address: version.factory, abi: moonaFactoryAbi, functionName: 'creationFeeWei' });
  const creator = getAddress(flags.get('creator') ?? '0x');
  const allocation = await quoteCreatorBuy(ctx.client, version, creationFeeWei, BigInt(allocationBps), creator);
  return [buildLaunch(version, { name, symbol, metadataURI, metadataHash: metadataHash as Hex, creatorTaxBps: BigInt(creatorTaxBps), allocationBps: BigInt(allocationBps), userSalt: userSalt as Hex }, creationFeeWei + allocation)];
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, ...rest] = positional;
  const txs = command === 'buy' || command === 'sell' ? await trade(command, rest, flags) : command === 'create' ? await create(rest, flags) : null;
  if (!txs) throw new Error('usage: 03-quote-and-build.ts <buy|sell|create> ...');
  console.log(json(txs));
}

runMain(import.meta.url, main);
