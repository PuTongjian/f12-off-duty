import type { NetworkRules } from './network-types.ts'

export const defaultNetworkRules: NetworkRules = { include: [], ignore: ['/favicon.ico'] }

export async function readNetworkRules(): Promise<NetworkRules> {
  const { networkRules } = await chrome.storage.local.get({ networkRules: defaultNetworkRules })
  return networkRules as NetworkRules
}
