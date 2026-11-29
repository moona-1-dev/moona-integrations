/**
 * Index the trades of one token as one continuous market: curve trades, then Uniswap v4 trades after graduation.
 *
 *   npm run example:trades -- <curve address> [--from-block N] [--to-block N]
 *
 * The rules this implements (each is how MOONA's reference indexer decides; see docs/04-trades-and-graduation.md):
 *   - Curve phase: `MoonaCurve.Bought` / `Sold`. Pool phase: the PoolManager's `Swap` for the pool id in the graduator's
 *     `Graduated` event, paired with `MoonaHook.TradeFeeCharged` (the ETH fee the Swap does not show) and, in the pool's
 *     first seconds, `MoonaHook.GuardShareBurned` (tokens burned from the buyer's output).
 *   - Identity: `${chainId}-${txHash}-${logIndex}`. Overlapping reads, retries and reorg re-reads cannot double a trade.
 *   - Whose trade: the venue's counterparty, unless it is a MOONA executing contract (receiver, router). Then the person is named by
 *     the receiver's `Bought` or the router's `SellExecuted` in the same transaction, which also gives the request id.
 *     A Base request is therefore never a second trade: only the market-chain execution is counted.
 *   - Prices are marginal prices before and after each fill: curve reserves folded from the launch state, pool prices from
 *     `Swap.sqrtPriceX96`.
 *
 * Needs a populated registry/4663.json.
 */
import { decodeEventLog, getAbiItem, getAddress, type Abi, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { moonaCurveAbi } from '../abis/MoonaCurve.ts';
import { moonaFactoryAbi } from '../abis/MoonaFactory.ts';
import { moonaGraduatorAbi } from '../abis/MoonaGraduator.ts';
import { moonaHookAbi } from '../abis/MoonaHook.ts';
import { moonaIntentRouterAbi } from '../abis/MoonaIntentRouter.ts';
import { moonaRHReceiverAbi } from '../abis/MoonaRHReceiver.ts';
import { buyReserveQuote, priceX18, priceX18FromSqrtPriceX96, sellReserveQuote } from '../vendor/core/price.ts';
import { normalizeV4Swap, poolManagerSwapAbi, v4TraderFill } from '../vendor/core/v4-swap.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { byChainOrder, dedupeLogs, getLogsPaged, logKey, settledBlock } from './_shared/logs.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { loadRegistry, MARKET_CHAIN_ID, requireExternal, requireVersions, type MoonaVersion } from './_shared/registry.ts';

export interface TradeRow {
  readonly key: string;
  readonly chainId: number;
  readonly venue: 'curve' | 'v4';
  readonly side: 'buy' | 'sell';
  /** The economic user, or null while no event names one. Never the executor or the relayer. */
  readonly trader: Address | null;
  /** What the venue saw: the curve's counterparty or the pool's `Swap.sender`. A MOONA contract on a cross-chain trade. */
  readonly executor: Address;
  /** The ETH the trader paid (buy, fees included) or received (sell, fees taken). */
  readonly quote: bigint;
  /** Tokens the trader received (buy, after any guard burn) or sold. */
  readonly tokens: bigint;
  readonly baseFee: bigint | null;
  readonly creatorTax: bigint | null;
  readonly windowTaxRemoved: bigint | null;
  readonly guardBurnedTokens: bigint | null;
  /** Marginal price, quote per token at 1e18, before and after the fill; 0n when the state could not be established. */
  readonly priceBeforeX18: bigint;
  readonly priceAfterX18: bigint;
  /** The ETH and tokens that moved the price (curve reserve legs, or the pool's own Swap amounts). Candles use these. */
  readonly reserveQuote: bigint;
  readonly reserveTokens: bigint;
  readonly blockNumber: bigint;
  /** Block timestamp, UTC seconds. */
  readonly timestamp: bigint;
  readonly transactionHash: Hex;
  readonly logIndex: number;
  /** The cross-chain request this execution settles (commitment, or sell intent digest); null for a same-chain trade. */
  readonly originRequestId: Hex | null;
}

export interface Reserves {
  /** Quote reserve including the immutable phantom quote, as `getReserves()` returns it. */
  readonly q: bigint;
  readonly t: bigint;
}

export interface TradeInputs {
  readonly chainId: number;
  readonly decimals: number;
  /** The curve's pricing state right after the launch transaction; null leaves curve prices at 0n. */
  readonly seed: Reserves | null;
  /** `Graduated.sqrtPriceX96`: the pool's opening price, from which the first swap's "before" price is taken. */
  readonly openingSqrtPriceX96: bigint | null;
  readonly curveLogs: readonly Log[];
  readonly swapLogs: readonly Log[];
  readonly feeLogs: readonly Log[];
  readonly guardLogs: readonly Log[];
  /** The receiver's `Bought` logs and the router's `SellExecuted` logs (empty on a version without them). */
  readonly receiverLogs: readonly Log[];
  readonly routerLogs: readonly Log[];
  /** Block timestamp by block number, for every block that holds a trade. */
  readonly timestamps: ReadonlyMap<bigint, bigint>;
  /** `transaction.from` of each swap's transaction. */
  readonly txFrom: ReadonlyMap<Hex, Address>;
  /** Every MOONA executing contract of every registered version: `rhReceiver` and `intentRouter`. */
  readonly executors: ReadonlySet<string>;
}

/**
 * The curve's pricing state right after the launch transaction, from immutables and the `Launched` event:
 * `trackedQuote` starts at 0 and the Creator Buy adds its net quote; `trackedTokens` starts at
 * `totalSupplyAtLaunch - reservedTokens` and the Creator Buy removes its tokens (core MoonaCurve.sol L327-328, L586-588).
 */
export function seedReserves(i: { phantomQuote: bigint; totalSupplyAtLaunch: bigint; reservedTokens: bigint; creatorAllocationNetQuote: bigint; creatorAllocationTokens: bigint }): Reserves {
  return { q: i.phantomQuote + i.creatorAllocationNetQuote, t: i.totalSupplyAtLaunch - i.reservedTokens - i.creatorAllocationTokens };
}

interface Decoded<A> {
  readonly key: string;
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly transactionHash: Hex;
  readonly address: Address;
  readonly eventName: string;
  readonly args: A;
}

function decodeAll<A>(chainId: number, abi: Abi, logs: readonly Log[]): Decoded<A>[] {
  return byChainOrder(dedupeLogs(chainId, logs)).map((log) => {
    const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics });
    if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) throw new Error('pending log');
    return { key: logKey(chainId, log), blockNumber: log.blockNumber, logIndex: log.logIndex, transactionHash: log.transactionHash, address: log.address, eventName: String(decoded.eventName), args: decoded.args as A };
  });
}

type CurveArgs = { buyer: Address; recipient: Address; quoteIn: bigint; tokensOut: bigint; baseFee: bigint; creatorTax: bigint; windowTaxRemoved: bigint; refund: bigint; seller: Address; tokensIn: bigint; quoteOut: bigint };
type SwapArgs = { id: Hex; sender: Address; amount0: bigint; amount1: bigint; sqrtPriceX96: bigint };
type FeeArgs = { poolId: Hex; buy: boolean; exactInput: boolean; poolEth: bigint; traderEth: bigint; baseFee: bigint; creatorTax: bigint };
type GuardArgs = { poolId: Hex; rawOutput: bigint; burned: bigint; elapsed: bigint };
type ReceiverArgs = { commitment: Hex; buyer: Address; token: Address };
type RouterArgs = { intentDigest: Hex; seller: Address; token: Address };

/** First unconsumed event of `pool` in the same transaction after `afterLog` that satisfies `match`. */
function takeNext<T extends { transactionHash: Hex; logIndex: number; key: string }>(pool: T[], used: Set<string>, tx: Hex, afterLog: number, match: (e: T) => boolean): T | undefined {
  const found = pool.find((e) => !used.has(e.key) && e.transactionHash === tx && e.logIndex > afterLog && match(e));
  if (found) used.add(found.key);
  return found;
}

export function normalizeTrades(input: TradeInputs): TradeRow[] {
  const curve = decodeAll<CurveArgs>(input.chainId, moonaCurveAbi, input.curveLogs).filter((e) => e.eventName === 'Bought' || e.eventName === 'Sold');
  const swaps = decodeAll<SwapArgs>(input.chainId, poolManagerSwapAbi, input.swapLogs);
  const fees = decodeAll<FeeArgs>(input.chainId, moonaHookAbi, input.feeLogs).filter((e) => e.eventName === 'TradeFeeCharged');
  const guards = decodeAll<GuardArgs>(input.chainId, moonaHookAbi, input.guardLogs).filter((e) => e.eventName === 'GuardShareBurned');
  const receiver = decodeAll<ReceiverArgs>(input.chainId, moonaRHReceiverAbi, input.receiverLogs).filter((e) => e.eventName === 'Bought');
  const router = decodeAll<RouterArgs>(input.chainId, moonaIntentRouterAbi, input.routerLogs).filter((e) => e.eventName === 'SellExecuted');
  const isExecutor = (address: Address) => input.executors.has(address.toLowerCase());

  const events = [...curve.map((e) => ({ venue: 'curve' as const, e })), ...swaps.map((e) => ({ venue: 'v4' as const, e }))]
    .sort((a, b) => Number(a.e.blockNumber - b.e.blockNumber) || a.e.logIndex - b.e.logIndex);

  let reserves = input.seed;
  let sqrt = input.openingSqrtPriceX96;
  const usedFee = new Set<string>();
  const usedGuard = new Set<string>();
  const usedReceiver = new Set<string>();
  const usedRouter = new Set<string>();
  const rows: TradeRow[] = [];

  for (const { venue, e } of events) {
    const timestamp = input.timestamps.get(e.blockNumber);
    if (timestamp === undefined) throw new Error(`no timestamp for block ${e.blockNumber}`);
    const base = { key: e.key, chainId: input.chainId, blockNumber: e.blockNumber, timestamp, transactionHash: e.transactionHash, logIndex: e.logIndex, originRequestId: null as Hex | null };
    if (venue === 'curve') {
      const a = e.args as CurveArgs;
      const buy = e.eventName === 'Bought';
      const reserveQuote = buy ? buyReserveQuote(a.quoteIn, a) : sellReserveQuote(a.quoteOut, a);
      const tokens = buy ? a.tokensOut : a.tokensIn;
      const executor = buy ? a.buyer : a.seller;
      const before = reserves ? priceX18(reserves.q, reserves.t, input.decimals) : 0n;
      if (reserves) reserves = buy ? { q: reserves.q + reserveQuote, t: reserves.t - tokens } : { q: reserves.q - reserveQuote, t: reserves.t + tokens };
      const after = reserves ? priceX18(reserves.q, reserves.t, input.decimals) : 0n;
      rows.push({
        ...base, venue, side: buy ? 'buy' : 'sell', trader: isExecutor(executor) ? null : executor, executor,
        quote: buy ? a.quoteIn : a.quoteOut, tokens, baseFee: a.baseFee, creatorTax: a.creatorTax, windowTaxRemoved: buy ? a.windowTaxRemoved : 0n,
        guardBurnedTokens: null, priceBeforeX18: before, priceAfterX18: after, reserveQuote, reserveTokens: tokens,
      });
      continue;
    }
    const a = e.args as SwapArgs;
    const swap = normalizeV4Swap(a.amount0, a.amount1);
    if (!swap) continue; // a zero-leg swap is not a trade
    const feeEvent = takeNext(fees, usedFee, e.transactionHash, e.logIndex, (f) => f.args.buy === (swap.side === 'buy') && f.args.poolEth === swap.quote);
    const fill = feeEvent ? v4TraderFill(swap, feeEvent.args) : null;
    const guard = swap.side === 'buy' ? takeNext(guards, usedGuard, e.transactionHash, e.logIndex, (g) => g.args.rawOutput === swap.tokens) : undefined;
    const before = sqrt === null ? 0n : priceX18FromSqrtPriceX96(sqrt, input.decimals);
    sqrt = a.sqrtPriceX96;
    const caller = input.txFrom.get(e.transactionHash) ?? null;
    rows.push({
      ...base, venue, side: swap.side, trader: isExecutor(a.sender) ? null : (caller ?? a.sender), executor: a.sender,
      quote: fill ? fill.quote : swap.quote, tokens: guard ? swap.tokens - guard.args.burned : swap.tokens,
      baseFee: fill ? fill.baseFee : null, creatorTax: fill ? fill.creatorTax : null, windowTaxRemoved: null, guardBurnedTokens: guard ? guard.args.burned : null,
      priceBeforeX18: before, priceAfterX18: priceX18FromSqrtPriceX96(a.sqrtPriceX96, input.decimals), reserveQuote: swap.quote, reserveTokens: swap.tokens,
    });
  }

  // Name the person behind a MOONA-executed trade, and tie the row to its request.
  return rows.map((row) => {
    if (row.trader !== null) return row;
    if (row.side === 'buy') {
      const named = takeNext(receiver, usedReceiver, row.transactionHash, row.logIndex, () => true);
      return named ? { ...row, trader: named.args.buyer, originRequestId: named.args.commitment } : row;
    }
    const named = takeNext(router, usedRouter, row.transactionHash, row.logIndex, () => true);
    return named ? { ...row, trader: named.args.seller, originRequestId: named.args.intentDigest } : row;
  });
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const curve = getAddress(positional[0] ?? '');
  const registry = loadRegistry(MARKET_CHAIN_ID);
  const versions = requireVersions(registry);
  const client = createClient(registry);
  await assertChain(client, registry);
  const maxRange = registry.getLogsMaxRange;
  const toBlock = flags.has('to-block') ? BigInt(flags.get('to-block') ?? '0') : settledBlock(await client.getBlockNumber(), registry.finality.reorgDepthBlocks);

  let version: MoonaVersion | undefined;
  for (const candidate of versions) {
    if ((await client.readContract({ address: candidate.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] })).exists) version = candidate;
  }
  if (!version) throw new Error(`${curve} is not a launch of any registered factory version`);
  const fromBlock = flags.has('from-block') ? BigInt(flags.get('from-block') ?? '0') : BigInt(version.deploymentBlock);
  const launchedEvent = getAbiItem({ abi: moonaFactoryAbi, name: 'Launched' });
  const [launchedLog] = await getLogsPaged(client, registry.chainId, { address: version.factory, event: launchedEvent, args: { curve }, fromBlock, toBlock, maxRange });
  if (!launchedLog) throw new Error('no Launched log in range');
  const launched = decodeEventLog({ abi: moonaFactoryAbi, eventName: 'Launched', data: launchedLog.data, topics: launchedLog.topics }).args;
  const read = <F extends 'phantomQuote' | 'totalSupplyAtLaunch' | 'reservedTokens'>(functionName: F) => client.readContract({ address: curve, abi: moonaCurveAbi, functionName });
  const [phantomQuote, totalSupplyAtLaunch, reservedTokens] = await Promise.all([read('phantomQuote'), read('totalSupplyAtLaunch'), read('reservedTokens')]);
  const decimals = 18; // MoonaToken is fixed at 18 decimals

  const range = { fromBlock: launchedLog.blockNumber ?? fromBlock, toBlock, maxRange };
  const bought = await getLogsPaged(client, registry.chainId, { address: curve, event: getAbiItem({ abi: moonaCurveAbi, name: 'Bought' }), ...range });
  const sold = await getLogsPaged(client, registry.chainId, { address: curve, event: getAbiItem({ abi: moonaCurveAbi, name: 'Sold' }), ...range });
  const graduatedLogs = await getLogsPaged(client, registry.chainId, { address: version.graduator, event: getAbiItem({ abi: moonaGraduatorAbi, name: 'Graduated' }), args: { curve }, ...range });
  const graduation = graduatedLogs[0] ? decodeEventLog({ abi: moonaGraduatorAbi, eventName: 'Graduated', data: graduatedLogs[0].data, topics: graduatedLogs[0].topics }).args : null;

  const empty: Log[] = [];
  let swapLogs = empty, feeLogs = empty, guardLogs = empty;
  if (graduation) {
    const poolManager = requireExternal(registry, 'poolManager');
    const poolFilter = { args: { id: graduation.poolId }, ...range };
    swapLogs = await getLogsPaged(client, registry.chainId, { address: poolManager, event: poolManagerSwapAbi[0], ...poolFilter });
    const hookArgs = { args: { poolId: graduation.poolId }, ...range };
    feeLogs = await getLogsPaged(client, registry.chainId, { address: version.hook, event: getAbiItem({ abi: moonaHookAbi, name: 'TradeFeeCharged' }), ...hookArgs });
    guardLogs = await getLogsPaged(client, registry.chainId, { address: version.hook, event: getAbiItem({ abi: moonaHookAbi, name: 'GuardShareBurned' }), ...hookArgs });
  }
  const receiverLogs = version.rhReceiver ? await getLogsPaged(client, registry.chainId, { address: version.rhReceiver, event: getAbiItem({ abi: moonaRHReceiverAbi, name: 'Bought' }), args: { token: launched.token }, ...range }) : empty;
  const routerLogs = version.intentRouter ? await getLogsPaged(client, registry.chainId, { address: version.intentRouter, event: getAbiItem({ abi: moonaIntentRouterAbi, name: 'SellExecuted' }), args: { token: launched.token }, ...range }) : empty;

  const txFrom = new Map<Hex, Address>();
  for (const log of swapLogs) {
    if (log.transactionHash && !txFrom.has(log.transactionHash)) txFrom.set(log.transactionHash, (await (client as PublicClient).getTransaction({ hash: log.transactionHash })).from);
  }
  const timestamps = new Map<bigint, bigint>();
  for (const log of [...bought, ...sold, ...swapLogs]) {
    if (log.blockNumber !== null && !timestamps.has(log.blockNumber)) timestamps.set(log.blockNumber, (await client.getBlock({ blockNumber: log.blockNumber })).timestamp);
  }
  const executors = new Set(versions.flatMap((v) => [v.rhReceiver, v.intentRouter]).filter((a): a is Address => a !== undefined).map((a) => a.toLowerCase()));
  const trades = normalizeTrades({
    chainId: registry.chainId, decimals,
    seed: seedReserves({ phantomQuote, totalSupplyAtLaunch, reservedTokens, creatorAllocationNetQuote: launched.creatorAllocationNetQuote, creatorAllocationTokens: launched.creatorAllocationTokens }),
    openingSqrtPriceX96: graduation?.sqrtPriceX96 ?? null,
    curveLogs: [...bought, ...sold], swapLogs, feeLogs, guardLogs, receiverLogs, routerLogs, timestamps, txFrom, executors,
  });
  console.log(json({ curve, token: launched.token, graduated: graduation !== null, poolId: graduation?.poolId ?? null, trades }));
}

runMain(import.meta.url, main);
