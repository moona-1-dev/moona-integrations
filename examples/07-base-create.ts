/**
 * Build, never send, a Base CREATE: the calldata of `MoonaBaseIngress.create(launch, payment, quote, options)` and the value it
 * must carry. You send it yourself, from the creator account, as a direct transaction.
 *
 *   npm run example:base-create -- --sender 0x.. --executor 0x.. --principal <wei> \
 *     --name <name> --symbol <symbol> --metadata-uri ipfs://b... --metadata-hash 0x.. --user-salt 0x.. \
 *     [--creator-tax-bps 0] [--allocation-bps 0] [--max-wallet-value <wei>] [--deployment <id>] [--across-api <url>]
 *
 * Every input is a public chain read, the public Across `suggested-fees` API, or an explicit input of yours:
 *   - the ingress's `enforcedOptions()`, `deliveryValue()`, `nonces(sender)` and its funding adapter's pools and tokens (Base reads);
 *   - the Across SpokePool's `fillDeadlineBuffer()` and `depositQuoteTimeBuffer()` (Base reads);
 *   - the LayerZero endpoint's quote of the exact AUTHORIZE message of this request (Base read);
 *   - Across's quote for the principal, the receiver and this request's message (set ACROSS_API_KEY for a production key);
 *   - `quote = abi.encode(uint32 timestamp, uint32 deadline)`, with Base's block time as the timestamp.
 *
 * The EXECUTOR is an input: for a CREATE it is carried inside the commitment but not enforced (anyone can complete a CREATE on
 * Robinhood Chain), yet the ingress refuses the zero address. MOONA's executor address is not published (it is not in the
 * registry), so there is none to read.
 *
 * The windows (600 s to the fill deadline, 3,600 s more to expiry) and the 10 % relay-fee margin are MOONA frontend policy, used
 * here as labelled example defaults (`EXAMPLE_POLICY`). A plan older than 30 s is not worth sending: build another.
 *
 * PRINCIPAL. The factory takes exactly `creationFeeWei()` plus the cost of the Creator Buy, to the wei: with `--allocation-bps 0` the
 * principal IS the creation fee. Compute it with `03-quote-and-build.ts create` (it prints the factory's value). The ingress cannot
 * check it; a CREATE that the factory refuses is not executed, and its principal comes back as WETH on Robinhood Chain after `expiry`.
 */
import { encodeFunctionData, type Address, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { Action, type XLaunchRequest } from '../vendor/core/codec.ts';
import { assertIngressRules, planIngress, type IngressPlan } from './_shared/ingress-plan.ts';
import { describePrepared, ingressContext, requireAddress, requireExecutor, requireUint, type PreparedTx } from './_shared/ingress-cli.ts';
import { parseArgs, runMain } from './_shared/main.ts';

/**
 * `MoonaFactory._isCanonicalMetadataURI`: 39 to 135 bytes, `ipfs://b`, then only `a`-`z` and `2`-`7`. The factory refuses anything
 * else when the request executes on Robinhood Chain (after the creator has paid), so it is refused here first.
 */
export function factoryAcceptsMetadataURI(uri: string): boolean {
  const bytes = new TextEncoder().encode(uri);
  if (bytes.length < 39 || bytes.length > 135) return false;
  const prefix = new TextEncoder().encode('ipfs://b');
  if (prefix.some((byte, index) => bytes[index] !== byte)) return false;
  for (let index = prefix.length; index < bytes.length; index += 1) {
    const byte = bytes[index]!;
    if (!((byte >= 0x61 && byte <= 0x7a) || (byte >= 0x32 && byte <= 0x37))) return false;
  }
  return true;
}

/**
 * The calldata of `create` for a plan made with a `launch`. The launch, the payment, the quote and the options are the plan's own:
 * the LayerZero fee was quoted for exactly this request, so none of them may be swapped afterwards. Refuses what the contracts would
 * revert on (`assertIngressRules`) and a metadata URI the factory would refuse at execution.
 */
export function buildBaseCreate(plan: IngressPlan, sender: Address): PreparedTx {
  const { request, payment } = plan;
  if (request.action !== Action.CREATE) throw new Error('the plan is not for a CREATE');
  if (request.creator.toLowerCase() !== sender.toLowerCase()) throw new Error('the sender is not the creator the plan was made for: the nonce and the commitment are the creator\'s');
  assertIngressRules({
    action: 'create', payment, quote: plan.quote, options: plan.options, value: plan.value, sender, state: plan.state, launch: request.launch,
  });
  if (!factoryAcceptsMetadataURI(request.launch.metadataURI)) {
    throw new Error('the factory would refuse this launch at execution (MoonaFactory._isCanonicalMetadataURI: ipfs://b, lower-case base32, 39 to 135 bytes); the principal would only come back as WETH on Robinhood Chain after expiry');
  }
  return {
    label: 'MoonaBaseIngress.create',
    to: plan.state.ingress,
    data: encodeFunctionData({ abi: moonaBaseIngressAbi, functionName: 'create', args: [request.launch, payment, plan.quote, plan.options] }),
    value: plan.value,
  };
}

export function launchFromFlags(flags: Map<string, string>): XLaunchRequest {
  const text = (flag: string) => flags.get(flag) ?? (() => { throw new Error(`--${flag} is required`); })();
  const word = (flag: string): Hex => {
    const value = text(flag);
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`--${flag} must be 32 bytes of hex`);
    return value as Hex;
  };
  return {
    name: text('name'), symbol: text('symbol'), metadataURI: text('metadata-uri'), metadataHash: word('metadata-hash'),
    creatorTaxBps: BigInt(flags.get('creator-tax-bps') ?? '0'), allocationBps: BigInt(flags.get('allocation-bps') ?? '0'),
    userSalt: word('user-salt'), anchorMetadata: true,
  };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const context = await ingressContext(flags);
  const sender = requireAddress('sender', flags.get('sender'));
  const executor = requireExecutor(flags.get('executor'));
  const plan = await planIngress({
    client: context.client, fetchFn: fetch, ingress: context.deployment.ingress, spokePool: context.spokePool, creator: sender, executor,
    principal: requireUint('principal', flags.get('principal')), launch: launchFromFlags(flags),
    ...(flags.has('max-wallet-value') ? { maximumWalletValue: requireUint('max-wallet-value', flags.get('max-wallet-value')) } : {}),
    ...(context.acrossApi ? { acrossApi: context.acrossApi } : {}), ...(context.acrossApiKey ? { acrossApiKey: context.acrossApiKey } : {}),
  });
  console.log(describePrepared(buildBaseCreate(plan, sender), plan));
}

runMain(import.meta.url, main);
