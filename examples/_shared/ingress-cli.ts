/**
 * The plumbing `07-base-create.ts` and `08-base-buy.ts` share: pick the Base ingress deployment from the registry, require the
 * executor, and print a prepared (unsent) transaction. Both examples stop with a clear message while the registry lists no
 * ingress deployment, which is the case until MOONA deploys.
 */
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import { createClient, assertChain } from './client.ts';
import type { IngressPlan, IngressReader } from './ingress-plan.ts';
import { json } from './main.ts';
import { INGRESS_CHAIN_ID, loadRegistry, requireExternal, requireIngress, type ChainRegistry, type IngressDeployment } from './registry.ts';

export interface PreparedTx {
  readonly label: string;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

/**
 * The ingress deployment to use. `requireIngress` throws `RegistryNotPopulatedError` while `registry/8453.json` lists none. With
 * several, name one with `--deployment <id>`; otherwise the one `active` deployment is used.
 */
export function selectIngressDeployment(registry: ChainRegistry, id: string | undefined): IngressDeployment {
  const deployments = requireIngress(registry);
  if (id !== undefined) {
    const named = deployments.find((deployment) => deployment.id === id);
    if (!named) throw new Error(`registry/${registry.chainId}.json lists no ingress deployment "${id}"`);
    return named;
  }
  const active = deployments.filter((deployment) => deployment.status === 'active');
  const [only] = active;
  if (active.length !== 1 || !only) throw new Error(`registry/${registry.chainId}.json lists ${active.length} active ingress deployments: pass --deployment <id>`);
  return only;
}

/**
 * The executor is an explicit input: the one address besides the buyer that may complete a BUY on Robinhood Chain (a CREATE can be
 * completed by anyone). MOONA's executor address is not published (it is not in the registry), so there is nothing to read.
 * Name your own executor, or your own account (the buyer can always execute its own BUY).
 */
export function requireExecutor(value: string | undefined): Address {
  if (!value) {
    throw new Error('--executor <address> is required. MOONA\'s executor address is not published; name your own executor, or your own account.');
  }
  if (!isAddress(value, { strict: false }) || isAddressEqual(value, zeroAddress)) throw new Error('--executor must be a non-zero address (the ingress reverts InvalidRequest for zero)');
  return getAddress(value);
}

export function requireAddress(flag: string, value: string | undefined): Address {
  if (!value || !isAddress(value, { strict: false })) throw new Error(`--${flag} <address> is required`);
  return getAddress(value);
}

export function requireUint(flag: string, value: string | undefined): bigint {
  if (value === undefined || !/^\d+$/.test(value)) throw new Error(`--${flag} <integer, in wei or base units> is required`);
  return BigInt(value);
}

/** Registry, RPC client and Across settings for one run, from the registry and the environment. */
export async function ingressContext(flags: Map<string, string>): Promise<{
  readonly registry: ChainRegistry;
  readonly deployment: IngressDeployment;
  readonly spokePool: Address;
  readonly client: IngressReader;
  readonly acrossApi: string | undefined;
  readonly acrossApiKey: string | undefined;
}> {
  const registry = loadRegistry(INGRESS_CHAIN_ID);
  const deployment = selectIngressDeployment(registry, flags.get('deployment'));
  const spokePool = requireExternal(registry, 'acrossSpokePool');
  const client = createClient(registry);
  await assertChain(client, registry);
  return {
    registry, deployment, spokePool, client: client as unknown as IngressReader, acrossApi: flags.get('across-api'),
    acrossApiKey: process.env.ACROSS_API_KEY,
  };
}

/** What is printed: the transaction, and the facts a person checks before sending it with their own wallet. */
export function describePrepared(tx: PreparedTx, plan: IngressPlan): string {
  return json({
    ...tx,
    note: 'Not sent. Send it from the sender account yourself, as a direct transaction (no smart-contract wallet, relayer or gas sponsor).',
    commitmentIfNonceUnchanged: plan.commitment,
    creatorNonce: plan.state.nonce,
    pricedAtBaseTimestamp: plan.pricedAtBaseTimestamp,
    buildAnotherPlanAfterBaseTimestamp: plan.sendBeforeBaseTimestamp,
    fillDeadline: plan.payment.fillDeadline,
    expiry: plan.payment.expiry,
    fundingInput: plan.payment.fundingInput,
    relayFee: plan.relayFee,
    messagingFee: plan.payment.messagingFee,
    executor: plan.payment.executor,
  });
}
