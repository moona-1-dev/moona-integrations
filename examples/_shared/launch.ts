/** Which registered factory version launched a curve. A launch is keyed by its curve address (`MoonaFactory.launchOf`). */
import type { Address, PublicClient, ReadContractReturnType } from 'viem';
import { moonaFactoryAbi } from '../../abis/MoonaFactory.ts';
import type { MoonaVersion } from './registry.ts';

/** `MoonaFactory.launchOf(curve)`: the launch record, `exists` false for an address the factory did not launch. */
export type LaunchRecord = ReadContractReturnType<typeof moonaFactoryAbi, 'launchOf'>;

/** The version whose factory launched `curve`, and its launch record. One `launchOf` read per version, first match wins. */
export async function findLaunch(client: PublicClient, versions: readonly MoonaVersion[], curve: Address): Promise<{ readonly version: MoonaVersion; readonly launch: LaunchRecord }> {
  for (const version of versions) {
    const launch = await client.readContract({ address: version.factory, abi: moonaFactoryAbi, functionName: 'launchOf', args: [curve] });
    if (launch.exists) return { version, launch };
  }
  throw new Error(`${curve} is not the curve of a launch of any registered factory version (pass the curve address, not the token: example 01 lists both)`);
}
