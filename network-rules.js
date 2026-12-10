export const defaultNetworkRules = { include: [], ignore: ['/favicon.ico'] }

export async function readNetworkRules() {
  const { networkRules } = await chrome.storage.local.get({ networkRules: defaultNetworkRules })
  return networkRules
}
