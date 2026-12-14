export {}

declare global {
  var fodNetworkRules: { readonly ready: Promise<boolean>; sync: () => Promise<boolean> }
}

let networkRulesReady = Promise.resolve(true)

function syncNetworkRules() {
  networkRulesReady = networkRulesReady.then(async () => {
    const result = await chrome.runtime.sendMessage({ target: 'network-panel', type: 'apply-rules' })
    return Boolean(result?.ok)
  }).catch(() => false)
  return networkRulesReady
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.networkRules) syncNetworkRules()
})

globalThis.fodNetworkRules = {
  get ready() { return networkRulesReady },
  sync: syncNetworkRules,
}
syncNetworkRules()
