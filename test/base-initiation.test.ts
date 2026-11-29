/**
 * Base CREATE and BUY builders (`examples/07-base-create.ts`, `08-base-buy.ts`, `_shared/ingress-plan.ts`), offline: a fake chain
 * client and a fake Across answer stand in for the network. The clock and nonce are chosen so that the request the builders
 * assemble IS the protocol's golden request (`fixtures/core-test-data.ts` `XCHAIN_GOLDEN`), so its commitment is the protocol's.
 *
 * The addresses, amounts and fee quotes are placeholders. Nothing here is a MOONA deployment or a market observation.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeFunctionData, encodeAbiParameters, keccak256, type Address, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { buildBaseBuy } from '../examples/08-base-buy.ts';
import { buildBaseCreate, factoryAcceptsMetadataURI } from '../examples/07-base-create.ts';
import { requireExecutor, selectIngressDeployment } from '../examples/_shared/ingress-cli.ts';
import {
  EXAMPLE_POLICY, acrossFeesUrl, acrossRouteOf, authorizeQuoteArgs, encodeAcrossQuote, feeWithMargin, ingressRelayFee, ingressRuleViolations, ingressWindow,
  parseSuggestedFees, planIngress, readIngressState, type IngressPlan, type IngressReader, type IngressRuleInput,
} from '../examples/_shared/ingress-plan.ts';
import { RegistryNotPopulatedError, type ChainRegistry } from '../examples/_shared/registry.ts';
import { XCHAIN_GOLDEN } from '../fixtures/core-test-data.ts';
import { AUTHORIZE, authMessage, commitment, requestMessage, type XLaunchRequest } from '../vendor/core/codec.ts';
import { notDeployedRegistry } from './helpers.ts';

const G = XCHAIN_GOLDEN;
const spokePool = '0x00000000000000000000000000000000000000a9' as Address;
const destinationPool = '0x00000000000000000000000000000000000000aa' as Address;
const adapter = '0x00000000000000000000000000000000000000ab' as Address;
const endpoint = '0x00000000000000000000000000000000000000ac' as Address;
const weth = '0x00000000000000000000000000000000000000b4' as Address;
const rhWeth = '0x00000000000000000000000000000000000000b5' as Address;
const options: Hex = '0x00030100110100000000000000000000000000030d40';
const peer: Hex = `0x${'00'.repeat(12)}${'cd'.repeat(20)}`;
const MESSAGING_FEE = 123_456_789_012n;
/** Chosen so that fillDeadline = baseNow + 600 and expiry = fillDeadline + 3600 = the golden request's 1,800,000,000. */
const BASE_NOW = G.create.expiry - 3_600n - 600n;
const creator = G.create.creator;
const executor = G.create.executor;

interface FakeOptions {
  readonly nonce: bigint;
  readonly creatorCode?: Hex | undefined;
  readonly buffers?: { fill: number; quoteTime: number };
  readonly lzTokenFee?: bigint;
}

/** Records every endpoint quote it is asked for. */
function fakeClient(opts: FakeOptions) {
  const quotes: unknown[][] = [];
  const client: IngressReader = {
    getChainId: async () => 8453,
    getBlock: async () => ({ timestamp: BASE_NOW }),
    getBytecode: async () => opts.creatorCode,
    readContract: async ({ functionName, args }) => {
      switch (functionName) {
        case 'receiver': return G.create.receiver;
        case 'factory': return G.create.factory;
        case 'destinationChain': return 4663n;
        case 'localChain': return 8453n;
        case 'configurationValid': return true;
        case 'deliveryValue': return 0n;
        case 'enforcedOptions': return options;
        case 'endpoint': return endpoint;
        case 'peerEid': return 30416;
        case 'peer': return peer;
        case 'nonces': return opts.nonce;
        case 'fundingAdapter': return adapter;
        case 'fillDeadlineBuffer': return opts.buffers?.fill ?? 21_600;
        case 'depositQuoteTimeBuffer': return opts.buffers?.quoteTime ?? 3_600;
        case 'sourcePool': return spokePool;
        case 'destinationPool': return destinationPool;
        case 'inputWETH': return weth;
        case 'outputWETH': return rhWeth;
        case 'quote': quotes.push([...(args ?? [])]); return { nativeFee: MESSAGING_FEE, lzTokenFee: opts.lzTokenFee ?? 0n };
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  };
  return { client, quotes };
}

const ROUTE = {
  originChainId: 8453, destinationChainId: 4663, inputToken: weth, outputToken: rhWeth, originSpokePool: spokePool, destinationSpokePool: destinationPool,
};

/** An Across answer in the shape the protocol's own parser reads, for `amount`, with a total relay fee of `fee`. */
function acrossBody(amount: bigint, fee: bigint, over: Record<string, unknown> = {}) {
  const part = (total: bigint) => ({ pct: '1', total: total.toString() });
  return {
    isAmountTooLow: false,
    inputToken: { address: weth, chainId: 8453 }, outputToken: { address: rhWeth, chainId: 4663 },
    spokePoolAddress: spokePool, destinationSpokePoolAddress: destinationPool,
    totalRelayFee: part(fee), relayerCapitalFee: part(fee / 4n), relayerGasFee: part(fee / 2n), lpFee: part(fee / 4n),
    outputAmount: (amount - fee).toString(), timestamp: (BASE_NOW - 120n).toString(),
    limits: { minDeposit: '10000000000', maxDeposit: '100000000000000000000', maxDepositInstant: '10000000000000000000' },
    ...over,
  };
}

function fakeFetch(amount: bigint, fee: bigint, over: Record<string, unknown> = {}, status = 200) {
  const urls: string[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify(acrossBody(amount, fee, over)), { status });
  }) as typeof fetch;
  return { fetchFn, urls };
}

const LAUNCH: XLaunchRequest = G.create.launch;
const ACROSS_FEE = 100_000_000_000n;

async function createPlan(): Promise<{ plan: IngressPlan; quotes: unknown[][]; urls: string[] }> {
  const { client, quotes } = fakeClient({ nonce: G.create.nonce });
  const { fetchFn, urls } = fakeFetch(G.create.principal, ACROSS_FEE);
  const plan = await planIngress({ client, fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.create.principal, launch: LAUNCH });
  return { plan, quotes, urls };
}

const buyArgs = { token: G.buy.buy.token, minOut: G.buy.buy.minOut };
async function buyPlan(): Promise<IngressPlan> {
  const { client } = fakeClient({ nonce: G.buy.nonce });
  const { fetchFn } = fakeFetch(G.buy.principal, 20_000_000_000_000_000n / 100n);
  return planIngress({ client, fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.buy.principal, buy: buyArgs });
}

test('CREATE: the request the plan assembles is the protocol\'s golden request, so its commitment is the protocol\'s', async () => {
  const { plan } = await createPlan();
  assert.equal(plan.commitment, G.createHashes.commitment);
  assert.equal(commitment(plan.request), G.createHashes.commitment);
  assert.equal(keccak256(requestMessage(plan.request)), G.createHashes.messageHash);
  assert.equal(keccak256(authMessage(plan.request, AUTHORIZE)), G.createHashes.authorizeHash);
});

test('BUY: the request the plan assembles is the protocol\'s golden request, so its commitment is the protocol\'s', async () => {
  const plan = await buyPlan();
  assert.equal(plan.commitment, G.buyHashes.commitment);
  assert.equal(plan.request.buy.recipient, creator, 'the tokens go to the sender: the ingress sets recipient = msg.sender');
  assert.equal(plan.request.refundTo, creator);
});

test('CREATE calldata decodes to the intended arguments and the value is fundingInput + messagingFee', async () => {
  const { plan } = await createPlan();
  const tx = buildBaseCreate(plan, creator);
  assert.equal(tx.to, G.create.ingress);
  const decoded = decodeFunctionData({ abi: moonaBaseIngressAbi, data: tx.data });
  assert.equal(decoded.functionName, 'create');
  const [launch, payment, quote, optionsArg] = decoded.args as unknown as [XLaunchRequest, typeof plan.payment, Hex, Hex];
  assert.deepEqual(launch, LAUNCH);
  assert.deepEqual(payment, plan.payment);
  assert.equal(quote, encodeAcrossQuote(BASE_NOW, BASE_NOW + 600n));
  assert.equal(optionsArg, options);
  assert.equal(payment.principal, G.create.principal);
  assert.equal(payment.executor, executor);
  assert.equal(payment.messagingFee, MESSAGING_FEE);
  assert.equal(payment.executionBudget, 0n);
  assert.equal(payment.expiry, G.create.expiry);
  assert.equal(payment.fillDeadline, Number(BASE_NOW + 600n));
  assert.equal(tx.value, payment.fundingInput + payment.messagingFee);
  assert.equal(tx.value, payment.maximumTotal);
});

test('BUY calldata decodes to the intended arguments and the value is fundingInput + messagingFee', async () => {
  const plan = await buyPlan();
  const tx = buildBaseBuy(plan, creator);
  const decoded = decodeFunctionData({ abi: moonaBaseIngressAbi, data: tx.data });
  assert.equal(decoded.functionName, 'buy');
  const [token, minOut, payment, quote, optionsArg] = decoded.args as unknown as [Address, bigint, typeof plan.payment, Hex, Hex];
  assert.equal(token.toLowerCase(), buyArgs.token.toLowerCase());
  assert.equal(minOut, buyArgs.minOut);
  assert.deepEqual(payment, plan.payment);
  assert.equal(quote, plan.quote);
  assert.equal(optionsArg, options);
  assert.equal(tx.value, payment.fundingInput + payment.messagingFee);
});

test('the messaging fee is the endpoint\'s quote of this request\'s exact AUTHORIZE message, from the ingress, to the peer, with the enforced options', async () => {
  const { plan, quotes } = await createPlan();
  assert.equal(quotes.length, 1);
  assert.deepEqual(quotes[0], [...authorizeQuoteArgs(plan.state, plan.request)]);
  const [params, sender] = quotes[0] as [{ dstEid: number; receiver: Hex; message: Hex; options: Hex; payInLzToken: boolean }, Address];
  assert.equal(params.message, authMessage(plan.request, AUTHORIZE));
  assert.equal(params.dstEid, 30416);
  assert.equal(params.receiver, peer);
  assert.equal(params.options, options);
  assert.equal(params.payInLzToken, false);
  assert.equal(sender, G.create.ingress);
});

test('the Across quote is asked for the principal, the receiver as recipient, and this request\'s own deposit message', async () => {
  const { plan, urls } = await createPlan();
  assert.equal(urls.length, 1);
  assert.equal(urls[0], acrossFeesUrl('https://app.across.to/api', acrossRouteOf(plan.state), { amount: G.create.principal, recipient: G.create.receiver, message: requestMessage(plan.request) }));
  const query = new URL(urls[0]!).searchParams;
  assert.equal(query.get('message'), requestMessage(plan.request));
  assert.equal(query.get('recipient'), G.create.receiver);
  assert.equal(query.get('amount'), G.create.principal.toString());
  assert.equal(query.get('originChainId'), '8453');
  assert.equal(query.get('destinationChainId'), '4663');
});

test('the relay fee covers its own deposit: the principal is what is left after Across\'s fee on the whole deposit, plus the margin', () => {
  const principal = 400_000_000_000_000n;
  const quote = { fee: ACROSS_FEE, amount: principal };
  const covering = (quote.fee * principal + (principal - quote.fee) - 1n) / (principal - quote.fee);
  assert.equal(ingressRelayFee(quote, principal, 0), covering);
  const withMargin = ingressRelayFee(quote, principal, 1_000);
  assert.equal(withMargin, feeWithMargin(covering, 1_000));
  // the fee scaled to the deposit never exceeds what is paid, so deposit - fee >= principal
  const deposit = principal + covering;
  assert.ok(deposit - (quote.fee * deposit + principal - 1n) / principal >= principal);
  assert.throws(() => ingressRelayFee({ fee: 0n, amount: principal }, principal, 0), /no relay fee/);
  assert.throws(() => ingressRelayFee({ fee: principal, amount: principal }, principal, 0), /no relay fee/);
  assert.throws(() => ingressRelayFee({ fee: 1n, amount: principal - 1n }, principal, 0), /no relay fee/);
});

test('the fill window is the smallest of the policy\'s and the SpokePool\'s two limits, and must exceed the plan age', () => {
  assert.deepEqual(ingressWindow(1_000n, { fillDeadlineBuffer: 21_600, depositQuoteTimeBuffer: 3_600 }), { fillDeadline: 1_600n, expiry: 5_200n });
  assert.deepEqual(ingressWindow(1_000n, { fillDeadlineBuffer: 21_600, depositQuoteTimeBuffer: 300 }), { fillDeadline: 1_300n, expiry: 4_900n });
  assert.throws(() => ingressWindow(1_000n, { fillDeadlineBuffer: 21_600, depositQuoteTimeBuffer: EXAMPLE_POLICY.planMaxAgeSeconds }), /plan age/);
  assert.throws(() => ingressWindow(0xffff_ff00n, { fillDeadlineBuffer: 21_600, depositQuoteTimeBuffer: 3_600 }), /uint32/);
});

test('a plan refuses an endpoint quote with a ZRO component, a wallet cap below the cost, and a creator that is a contract', async () => {
  const zro = fakeClient({ nonce: 1n, lzTokenFee: 1n });
  await assert.rejects(planIngress({ client: zro.client, fetchFn: fakeFetch(G.create.principal, ACROSS_FEE).fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.create.principal, launch: LAUNCH }), /ZRO/);
  const capped = fakeClient({ nonce: 1n });
  await assert.rejects(planIngress({ client: capped.client, fetchFn: fakeFetch(G.create.principal, ACROSS_FEE).fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.create.principal, launch: LAUNCH, maximumWalletValue: G.create.principal }), /wallet cap/);
  const wrongPool = fakeClient({ nonce: 1n });
  await assert.rejects(planIngress({ client: wrongPool.client, fetchFn: fakeFetch(G.create.principal, ACROSS_FEE).fetchFn, ingress: G.create.ingress, spokePool: destinationPool, creator, executor, principal: G.create.principal, launch: LAUNCH }), /another SpokePool/);
  const contractCreator = fakeClient({ nonce: 1n, creatorCode: '0x6001' });
  const plan = await planIngress({ client: contractCreator.client, fetchFn: fakeFetch(G.create.principal, ACROSS_FEE).fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.create.principal, launch: LAUNCH });
  assert.throws(() => buildBaseCreate(plan, creator), /EIP-7702 designator/);
});

test('an EIP-7702 delegated creator (code exactly 0xef0100 + 20 bytes) passes the key-controlled rule; any other code does not', () => {
  const base = validRuleInput();
  const designator = `0xef0100${'ab'.repeat(20)}` as Hex;
  assert.deepEqual(ingressRuleViolations({ ...base, state: { ...base.state, creatorCode: designator } }), []);
  assert.equal(ingressRuleViolations({ ...base, state: { ...base.state, creatorCode: `${designator}00` as Hex } }).length, 1);
  assert.equal(ingressRuleViolations({ ...base, state: { ...base.state, creatorCode: '0xef0100' } }).length, 1);
  assert.equal(ingressRuleViolations({ ...base, state: { ...base.state, creatorCode: '0x' } }).length, 0);
});

test('Across answers that are not a price are refused: wrong route, inconsistent figures, stale, over what relayers fill at once, zero fee', () => {
  const amount = 400_000_000_000_000n;
  const route = { ...ROUTE, amount };
  const parse = (over: Record<string, unknown> = {}, status = 200, fee = ACROSS_FEE) => parseSuggestedFees(status, acrossBody(amount, fee, over), route, BASE_NOW, 600);
  assert.equal(parse().fee, ACROSS_FEE);
  assert.throws(() => parse({ inputToken: { address: rhWeth, chainId: 8453 } }), /route/);
  assert.throws(() => parse({ spokePoolAddress: destinationPool }), /SpokePools/);
  assert.throws(() => parse({ outputAmount: amount.toString() }), /output plus fee/);
  assert.throws(() => parse({ timestamp: (BASE_NOW - 601n).toString() }), /older/);
  assert.throws(() => parse({ timestamp: (BASE_NOW + 61n).toString() }), /ahead/);
  assert.throws(() => parse({ limits: { minDeposit: '1', maxDeposit: '2', maxDepositInstant: '1' } }), /above/);
  assert.throws(() => parse({ limits: { minDeposit: '1', maxDeposit: '100000000000000000000' } }), /missing or malformed/);
  assert.throws(() => parse({ isAmountTooLow: true }), /below the route minimum/);
  assert.throws(() => parse({}, 200, 0n), /zero fee/);
  assert.throws(() => parse({}, 200, amount), /not below the amount/);
  assert.throws(() => parseSuggestedFees(400, { code: 'AMOUNT_TOO_HIGH' }, route, BASE_NOW, 600), /above what the route can carry/);
  assert.throws(() => parseSuggestedFees(503, undefined, route, BASE_NOW, 600), /HTTP 503/);
});

/** A payment and state that satisfy every rule; each test below breaks one. */
function validRuleInput(): IngressRuleInput {
  const principal = 1_000n;
  const payment = {
    principal, fundingInput: 1_010n, messagingFee: 50n, executionBudget: 0n, executionReward: 0n, maximumTotal: 1_060n,
    expiry: BASE_NOW + 4_200n, fillDeadline: Number(BASE_NOW + 600n), executor,
  };
  return {
    action: 'create', payment, value: 1_060n, sender: creator, launch: { anchorMetadata: true },
    quote: encodeAbiParameters([{ type: 'uint32' }, { type: 'uint32' }], [Number(BASE_NOW), payment.fillDeadline]), options,
    state: { chainId: 8453, localChain: 8453n, destinationChain: 4663n, deliveryValue: 0n, enforcedOptions: options, baseNow: BASE_NOW, creatorCode: undefined },
  };
}

test('the builders refuse each input the ingress, the Across adapter or the LayerZero adapter would revert on', () => {
  const base = validRuleInput();
  assert.deepEqual(ingressRuleViolations(base), []);
  const withPayment = (change: Partial<typeof base.payment>, value?: bigint): IngressRuleInput => ({ ...base, payment: { ...base.payment, ...change }, value: value ?? base.value });
  const cases: [string, IngressRuleInput, RegExp][] = [
    ['zero principal', withPayment({ principal: 0n }), /principal must not be zero/],
    ['zero executor', withPayment({ executor: '0x0000000000000000000000000000000000000000' }), /executor must not be the zero address/],
    ['fundingInput below principal', withPayment({ fundingInput: 999n }), /fundingInput must be at least/],
    ['reward above budget', withPayment({ executionReward: 1n }), /executionReward must not exceed/],
    ['budget not deliveryValue', withPayment({ executionBudget: 1n, executionReward: 1n }), /executionBudget must equal/],
    ['expiry passed', withPayment({ expiry: BASE_NOW }), /expiry must be after/],
    ['fillDeadline passed', { ...withPayment({ fillDeadline: Number(BASE_NOW) }), quote: encodeAcrossQuote(BASE_NOW, BASE_NOW) }, /fillDeadline must be after/],
    ['fillDeadline after expiry', withPayment({ expiry: BASE_NOW + 599n }), /fillDeadline must not be after/],
    ['value above maximumTotal', withPayment({ maximumTotal: 1_059n }), /must not exceed payment.maximumTotal/],
    ['value not fundingInput + messagingFee', withPayment({}, 1_059n), /must equal payment.fundingInput \+ payment.messagingFee/],
    ['options differ from enforcedOptions', { ...base, options: '0x00030100110100000000000000000000000000030d41' }, /byte-identical/],
    ['quote deadline differs from fillDeadline', { ...base, quote: encodeAcrossQuote(BASE_NOW, BASE_NOW + 601n) }, /must equal payment.fillDeadline/],
    ['quote deadline past expiry', { ...base, quote: encodeAcrossQuote(BASE_NOW, BASE_NOW + 4_201n) }, /must not be after payment.expiry/],
    ['quote not two uint32', { ...base, quote: '0x1234' }, /abi.encode\(uint32 timestamp, uint32 deadline\)/],
    ['wrong chain', { ...base, state: { ...base.state, chainId: 1 } }, /RPC serves chain 1/],
    ['wrong destination', { ...base, state: { ...base.state, destinationChain: 1n } }, /destination chain 1/],
    ['create without anchored metadata', { ...base, launch: { anchorMetadata: false } }, /anchorMetadata must be true/],
    ['buy of the zero token', { ...base, action: 'buy', token: '0x0000000000000000000000000000000000000000' }, /token must not be the zero address/],
  ];
  for (const [label, input, pattern] of cases) {
    const violations = ingressRuleViolations(input);
    assert.ok(violations.some((violation) => pattern.test(violation)), `${label}: expected ${pattern}, got ${JSON.stringify(violations)}`);
  }
});

test('create refuses a metadata URI the factory would refuse at execution; the protocol\'s own canonical URI passes', async () => {
  assert.equal(factoryAcceptsMetadataURI(LAUNCH.metadataURI), true);
  for (const bad of ['', 'ipfs://Qm1', `${LAUNCH.metadataURI}/path`, LAUNCH.metadataURI.toUpperCase(), 'ipfs://b' + 'a'.repeat(30), 'ipfs://b' + 'a'.repeat(128), 'ipfs://b0000000000000000000000000000000000000000', 'https://example.invalid/x']) {
    assert.equal(factoryAcceptsMetadataURI(bad), false, bad);
  }
  const { client } = fakeClient({ nonce: G.create.nonce });
  const plan = await planIngress({
    client, fetchFn: fakeFetch(G.create.principal, ACROSS_FEE).fetchFn, ingress: G.create.ingress, spokePool, creator, executor, principal: G.create.principal,
    launch: { ...LAUNCH, metadataURI: 'ipfs://not-a-cid' },
  });
  assert.throws(() => buildBaseCreate(plan, creator), /_isCanonicalMetadataURI/);
});

test('a plan cannot be built for one account and sent as another, or used for the other action', async () => {
  const { plan } = await createPlan();
  assert.throws(() => buildBaseCreate(plan, '0x00000000000000000000000000000000000000d5'), /not the creator/);
  assert.throws(() => buildBaseBuy(plan, creator), /not for a BUY/);
  assert.throws(() => buildBaseCreate({ ...plan, value: plan.value + 1n }, creator), /value must equal/);
});

test('reading the ingress state is public reads only: the nonce read is the creator\'s, at the read, and Base\'s own clock is used', async () => {
  const { client } = fakeClient({ nonce: 41n });
  const state = await readIngressState(client, G.create.ingress, creator, spokePool);
  assert.equal(state.nonce, 41n);
  assert.equal(state.baseNow, BASE_NOW);
  assert.equal(state.fillDeadlineBuffer, 21_600);
  assert.equal(state.depositQuoteTimeBuffer, 3_600);
});

test('while the registry lists no ingress deployment, the examples stop with a message that names the registry file', () => {
  const registry = notDeployedRegistry(8453);
  assert.throws(() => selectIngressDeployment(registry, undefined), RegistryNotPopulatedError);
  assert.throws(() => selectIngressDeployment(registry, undefined), /registry not populated for chain 8453/);
});

test('with deployments listed, one active deployment is used; several need a name; an unknown name is refused', () => {
  const deployment = (id: string, status: 'active' | 'closed') => ({ id, status, ingress: G.create.ingress }) as unknown as NonNullable<ChainRegistry['deployment']['ingressDeployments']>[number];
  const registryWith = (...list: ReturnType<typeof deployment>[]) => ({ chainId: 8453, deployment: { status: 'deployed', ingressDeployments: list } }) as unknown as ChainRegistry;
  assert.equal(selectIngressDeployment(registryWith(deployment('a', 'closed'), deployment('b', 'active')), undefined).id, 'b');
  assert.throws(() => selectIngressDeployment(registryWith(deployment('a', 'active'), deployment('b', 'active')), undefined), /pass --deployment/);
  assert.equal(selectIngressDeployment(registryWith(deployment('a', 'active'), deployment('b', 'active')), 'a').id, 'a');
  assert.throws(() => selectIngressDeployment(registryWith(deployment('a', 'active')), 'zz'), /no ingress deployment "zz"/);
});

test('the executor is an explicit non-zero input, and the refusal says MOONA\'s executor address is not published', () => {
  assert.throws(() => requireExecutor(undefined), /--executor <address> is required\. MOONA's executor address is not published/);
  assert.throws(() => requireExecutor('0x0000000000000000000000000000000000000000'), /non-zero/);
  assert.throws(() => requireExecutor('0x1234'), /non-zero/);
  assert.equal(requireExecutor(executor.toLowerCase()), executor);
});
