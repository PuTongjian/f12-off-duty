let networkRulesReady = Promise.resolve()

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

syncNetworkRules()
