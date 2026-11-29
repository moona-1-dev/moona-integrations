/**
 * Build, never send, a Base BUY: the calldata of `MoonaBaseIngress.buy(token, minOut, payment, quote, options)` and the value it
 * must carry. You send it yourself, from the buyer account, as a direct transaction.
 *
 *   npm run example:base-buy -- --sender 0x.. --executor 0x.. --token 0x.. --min-out <token base units> --principal <wei> \
 *     [--max-wallet-value <wei>] [--deployment <id>] [--across-api <url>]
 *
 * The tokens, and any refund of the part of the principal the market did not spend, go to the SENDER on Robinhood Chain: there is
 * no recipient parameter, so the sender must control the same address there.
 *
 * Inputs are the same kinds as `07-base-create.ts`: public Base reads, the LayerZero endpoint's quote of the exact AUTHORIZE message,
 * Across's public `suggested-fees` quote for this request's message, and explicit inputs of yours. Two of the explicit ones matter:
 *   - `--min-out` is inside the commitment and binds whichever venue (curve or pool) runs when the request executes. Get it from a
 *     public quote on Robinhood Chain (`previewBuy`, or the V4 Quoter; see `03-quote-and-build.ts`) and cut your own slippage. A BUY's
 *     terms are public on Base before it executes and a named executor may pick the moment, so a loose `--min-out` is the buyer's risk.
 *   - `--executor` names the one address besides the buyer that may execute the BUY on Robinhood Chain (`MoonaRHReceiver.tryBuy`).
 *     MOONA's executor address is not published (it is not in the registry). Name your own executor, or your own account: the
 *     buyer can always execute its own BUY, which needs gas on Robinhood Chain.
 *
 * The windows and the 10 % relay-fee margin are MOONA frontend policy, used as labelled example defaults (`EXAMPLE_POLICY`).
 * `--token` is not checked against the factory here (a token that is not a launch of the version is refused at execution, after you
 * have paid): check it with `MoonaFactory.launchOf(MoonaToken.curve())` on Robinhood Chain first.
 */
import { encodeFunctionData, type Address } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { Action } from '../vendor/core/codec.ts';
import { assertIngressRules, planIngress, type IngressPlan } from './_shared/ingress-plan.ts';
import { describePrepared, ingressContext, requireAddress, requireExecutor, requireUint, type PreparedTx } from './_shared/ingress-cli.ts';
import { parseArgs, runMain } from './_shared/main.ts';

/**
 * The calldata of `buy` for a plan made with a `buy` request. The token, floor, payment, quote and options are the plan's own: the
 * LayerZero fee was quoted for exactly this request, so none of them may be swapped afterwards. Refuses what the contracts would
 * revert on (`assertIngressRules`).
 */
export function buildBaseBuy(plan: IngressPlan, sender: Address): PreparedTx {
  const { request, payment } = plan;
  if (request.action !== Action.BUY) throw new Error('the plan is not for a BUY');
  if (request.creator.toLowerCase() !== sender.toLowerCase()) throw new Error('the sender is not the buyer the plan was made for: the nonce and the commitment are the buyer\'s');
  assertIngressRules({
    action: 'buy', payment, quote: plan.quote, options: plan.options, value: plan.value, sender, state: plan.state, token: request.buy.token,
  });
  return {
    label: 'MoonaBaseIngress.buy',
    to: plan.state.ingress,
    data: encodeFunctionData({
      abi: moonaBaseIngressAbi, functionName: 'buy', args: [request.buy.token, request.buy.minOut, payment, plan.quote, plan.options],
    }),
    value: plan.value,
  };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const context = await ingressContext(flags);
  const sender = requireAddress('sender', flags.get('sender'));
  const executor = requireExecutor(flags.get('executor'));
  const minOut = requireUint('min-out', flags.get('min-out'));
  if (minOut === 0n) throw new Error('--min-out must not be zero: a zero floor lets any price execute (the contract accepts it; this example does not)');
  const plan = await planIngress({
    client: context.client, fetchFn: fetch, ingress: context.deployment.ingress, spokePool: context.spokePool, creator: sender, executor,
    principal: requireUint('principal', flags.get('principal')), buy: { token: requireAddress('token', flags.get('token')), minOut },
    ...(flags.has('max-wallet-value') ? { maximumWalletValue: requireUint('max-wallet-value', flags.get('max-wallet-value')) } : {}),
    ...(context.acrossApi ? { acrossApi: context.acrossApi } : {}), ...(context.acrossApiKey ? { acrossApiKey: context.acrossApiKey } : {}),
  });
  console.log(describePrepared(buildBaseBuy(plan, sender), plan));
}

runMain(import.meta.url, main);
