/**
 * Check whether the LayerZero authorization of a Base CREATE or BUY can be delivered to Robinhood Chain by you, build the
 * `EndpointV2.lzReceive` call and simulate it with `eth_call`. One pass; nothing is sent.
 *
 *   npm run example:redeliver -- --commitment 0x<64 hex> --tx 0x<Base transaction of the request> --caller 0x.. [--deployment <id>]
 *
 * Why this exists: a request needs two legs on Robinhood Chain, the Across fill and the LayerZero authorization. LayerZero's own
 * executor normally delivers the authorization. If it does not, the protocol's own executor re-delivers it by calling the endpoint's
 * `lzReceive` with the packet from the ingress's `PacketSent` log (core `apps/xchain/src/chain/ports.viem.ts`, case `lz-receive`).
 * The adapter's `lzReceive` accepts only the endpoint as its caller, so the call goes to the endpoint, not the adapter.
 *
 * STATUS OF WHAT THIS RELIES ON. The adapter's guards are source-verified. What the ENDPOINT requires (a verified payload for this
 * nonce, earlier nonces verified first, any account allowed to call `lzReceive`) is INFERRED from LayerZero's published interface and
 * from the protocol's recovery call and fork tests; the endpoint's source is not in the protocol repository. The simulation is the
 * check: a revert (`LZ_PayloadHashNotFound`, `LZ_InvalidNonce`, `LZ_Unauthorized`...) means do not send.
 *
 * If the request has expired, delivering the authorization no longer helps: use `10-settle-request.ts` for `tryRefund`.
 */
import { addressWord } from '../vendor/core/codec.ts';
import { type Address, type Hex } from 'viem';
import { moonaBaseIngressAbi } from '../abis/MoonaBaseIngress.ts';
import { readReceiver, type ReceiverReader } from './10-settle-request.ts';
import { assertChain, createClient } from './_shared/client.ts';
import { assessRedelivery } from './_shared/execution-rules.ts';
import {
  authorizationPackets, endpointV2Abi, lzReceiveCall, payloadHashOf, requireBytes32, requireCaller, requireVersionField, simulate, type SimulationClient,
} from './_shared/execution-io.ts';
import { selectIngressDeployment } from './_shared/ingress-cli.ts';
import { json, parseArgs, runMain } from './_shared/main.ts';
import { INGRESS_CHAIN_ID, loadRegistry, MARKET_CHAIN_ID, requireVersions } from './_shared/registry.ts';

export interface RedeliveryReader extends ReceiverReader {
  getTransactionReceipt(args: { hash: Hex }): Promise<{ readonly logs: readonly { readonly address: Address; readonly topics: readonly Hex[]; readonly data: Hex }[] }>;
}

export async function checkRedelivery(input: {
  readonly base: RedeliveryReader; readonly market: ReceiverReader; readonly simulator: SimulationClient;
  readonly ingress: Address; readonly receiver: Address; readonly rhAuth: Address; readonly commitment: Hex; readonly txHash: Hex; readonly caller: Address;
}) {
  const baseEndpoint = (await input.base.readContract({ address: input.ingress, abi: moonaBaseIngressAbi, functionName: 'endpoint' })) as Address;
  const receipt = await input.base.getTransactionReceipt({ hash: input.txHash });
  const packets = authorizationPackets(receipt.logs, baseEndpoint, input.commitment).filter(
    (packet) => packet.receiver.toLowerCase() === input.rhAuth.toLowerCase() && packet.sender.toLowerCase() === addressWord(input.ingress).toLowerCase(),
  );
  const [packet] = packets;
  if (!packet) return { packet: null, assessment: null, call: null, simulation: null, note: 'No LayerZero authorization packet for this commitment, from this ingress to the Robinhood Chain adapter, in that transaction.' };

  const rhEndpoint = (await input.market.readContract({ address: input.rhAuth, abi: moonaBaseIngressAbi, functionName: 'endpoint' })) as Address;
  const [{ now, state, request }, delivered, endpointHash] = await Promise.all([
    readReceiver(input.market, input.receiver, input.commitment),
    input.market.readContract({ address: input.rhAuth, abi: moonaBaseIngressAbi, functionName: 'delivered', args: [packet.guid] }) as Promise<boolean>,
    input.market.readContract({ address: rhEndpoint, abi: endpointV2Abi, functionName: 'inboundPayloadHash', args: [input.rhAuth, packet.srcEid, packet.sender, packet.nonce] }) as Promise<Hex>,
  ]);
  const assessment = assessRedelivery({
    authenticated: state.authenticated, guidDelivered: delivered, expired: request !== null && now >= request.expiry,
    endpointPayloadHash: endpointHash, packetPayloadHash: payloadHashOf(packet),
  });
  const call = lzReceiveCall(rhEndpoint, input.rhAuth, packet);
  const simulation = assessment.state === 'verified-deliverable' ? await simulate(input.simulator, input.caller, call) : null;
  return {
    packet: { nonce: packet.nonce, guid: packet.guid, srcEid: packet.srcEid, dstEid: packet.dstEid },
    assessment, call, simulation,
    note: 'Nothing was sent. Deliver in the order Base sent the packets of one ingress (an earlier unverified nonce makes a later delivery revert LZ_InvalidNonce in the protocol\'s fork tests). The sender pays Robinhood Chain gas and earns nothing.',
  };
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const baseRegistry = loadRegistry(INGRESS_CHAIN_ID);
  const deployment = selectIngressDeployment(baseRegistry, flags.get('deployment'));
  const marketRegistry = loadRegistry(MARKET_CHAIN_ID);
  const version = requireVersions(marketRegistry).find((candidate) => candidate.id === deployment.marketVersionId);
  if (!version) throw new Error(`registry/${MARKET_CHAIN_ID}.json lists no market version "${deployment.marketVersionId}"`);
  const baseClient = createClient(baseRegistry);
  const marketClient = createClient(marketRegistry);
  await Promise.all([assertChain(baseClient, baseRegistry), assertChain(marketClient, marketRegistry)]);
  const txHash = requireBytes32('tx', flags.get('tx'));
  console.log(json(await checkRedelivery({
    base: baseClient as unknown as RedeliveryReader, market: marketClient as unknown as ReceiverReader, simulator: marketClient as unknown as SimulationClient,
    ingress: deployment.ingress, receiver: requireVersionField(version, 'rhReceiver'), rhAuth: requireVersionField(version, 'rhAuth'),
    commitment: requireBytes32('commitment', flags.get('commitment')), txHash, caller: requireCaller(flags.get('caller')),
  })));
}

runMain(import.meta.url, main);
