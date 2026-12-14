import { readNetworkRules } from './network-rules.ts'
import { PROTOCOL_VERSION, type HealthRequest } from '@fod/protocol'
import type { NetworkRules, ReadSnapshot, SetRules } from './network-types.ts'

type NetworkTarget = chrome.scripting.InjectionTarget & { documentIds: [string] }
type VueRoot = Element & {
  __vue_app__?: {
    config: { globalProperties: { $router?: {
      currentRoute: { value: { matched: { components?: { default?: { __file?: unknown } } }[] } }
    } } }
  }
}

const MENU_ID = 'copy-current-source-path'
const NATIVE_HOST_NAME = 'com.f12offduty.host'
const HOST_PATTERNS = ['http://localhost/*', 'http://127.0.0.1/*']

let offscreenCreation: Promise<void> | undefined
let nativePort: chrome.runtime.Port | undefined
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let reconnectDelay = 250

function connectNativeHost() {
  if (nativePort || reconnectTimer) return
  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME)
    nativePort = port
    port.onMessage.addListener((message: unknown) => {
      if (!message || typeof message !== 'object') return
      const request = message as Partial<HealthRequest>
      if (request.type !== 'health-check' || typeof request.id !== 'string') return
      reconnectDelay = 250
      port.postMessage({
        version: PROTOCOL_VERSION,
        id: request.id,
        type: 'health-result',
        host: true,
        extensionConnected: true,
        extensionVersion: chrome.runtime.getManifest().version,
      })
    })
    port.onDisconnect.addListener(() => {
      if (nativePort !== port) return
      nativePort = undefined
      if (reconnectTimer) return
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined
        connectNativeHost()
      }, reconnectDelay)
      reconnectDelay = Math.min(reconnectDelay * 2, 5000)
    })
  } catch {
    if (reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      connectNativeHost()
    }, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, 5000)
  }
}

async function readPageSourcePath(tabId: number, pageUrl: string) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [pageUrl],
      func: (clickedUrl) => {
        if (location.href !== clickedUrl) return null

        const app = (document.querySelector('#app') as VueRoot | null)?.__vue_app__
        const router = app?.config.globalProperties.$router
        const route = router?.currentRoute.value.matched.at(-1)
        return route?.components?.default?.__file ?? null
      },
    })

    if (typeof result !== 'string') return null

    const sourcePath = result.replaceAll('\\', '/').replace(/^\.\//, '')
    if (!/^src\/[^\r\n\0]+\.vue$/.test(sourcePath)) return null

    const segments = sourcePath.split('/')
    return segments.some((segment) => !segment || segment === '.' || segment === '..')
      ? null
      : sourcePath
  } catch (error) {
    console.debug('Could not read the Vue source path from the page.', error)
    return null
  }
}

async function showCopyFailure(tabId: number, message: string) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      args: [message],
      func: (text) => {
        const id = 'copy-source-path-extension-error'
        document.getElementById(id)?.remove()

        const notice = document.createElement('div')
        notice.id = id
        notice.setAttribute('role', 'alert')
        notice.textContent = text
        Object.assign(notice.style, {
          position: 'fixed',
          right: '16px',
          bottom: '16px',
          zIndex: '2147483647',
          maxWidth: 'calc(100vw - 64px)',
          padding: '12px 16px',
          borderRadius: '8px',
          background: '#8a241e',
          color: '#fff',
          font: '14px/1.5 system-ui, sans-serif',
          pointerEvents: 'none',
        })
        document.documentElement.appendChild(notice)
        setTimeout(() => notice.remove(), 4000)
      },
    })
  } catch (error) {
    console.error(message, error)
  }
}

function createContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: '复制当前页面源码路径',
      contexts: ['all'],
      documentUrlPatterns: HOST_PATTERNS,
    })
  })
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html')
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl],
  })

  if (contexts.length > 0) return

  if (!offscreenCreation) {
    offscreenCreation = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: 'Copy source paths and selected network data to the clipboard.',
      })
      .finally(() => {
        offscreenCreation = undefined
      })
  }

  await offscreenCreation
}

async function copyText(text: string) {
  await ensureOffscreenDocument()
  const result = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'copy-to-clipboard',
    text,
  })
  if (!result?.ok) throw new Error(result?.error || 'Could not write to the clipboard.')
}

async function readNetworkSnapshot(target: NetworkTarget, selectedId: number | null, revision: number | null) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target,
    world: 'MAIN',
    func: (id: number | null, revision: number | null) => (
      (globalThis as typeof globalThis & Record<symbol, ReadSnapshot | undefined>)
        [Symbol.for('copy-source-path-extension.network')]?.(id, revision)
    ),
    args: [selectedId, revision],
  })
  if (!result) throw new Error('Network capture is unavailable.')
  return result
}

async function applyNetworkRules(target: NetworkTarget) {
  const rules = await readNetworkRules()
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target,
    world: 'MAIN',
    func: (rules: NetworkRules) => (
      (globalThis as typeof globalThis & Record<symbol, SetRules | undefined>)
        [Symbol.for('copy-source-path-extension.network-rules')]?.(rules)
    ),
    args: [rules],
  })
  if (!result) throw new Error('Network capture is unavailable.')
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'network-panel' || sender.frameId !== 0 ||
      sender.tab?.id === undefined || !sender.documentId ||
      !/^http:\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/.test(sender.url ?? '')) return false

  connectNativeHost()
  const target: NetworkTarget = { tabId: sender.tab.id, documentIds: [sender.documentId] }
  let operation: Promise<unknown>
  if (message.type === 'snapshot' &&
      (message.selectedId === null || Number.isSafeInteger(message.selectedId)) &&
      (message.revision === null || Number.isSafeInteger(message.revision))) {
    operation = readNetworkSnapshot(target, message.selectedId, message.revision)
  } else if (message.type === 'copy' && typeof message.text === 'string' &&
             message.text.length <= 2 * 1024 * 1024) {
    operation = copyText(message.text)
  } else if (message.type === 'apply-rules') {
    operation = applyNetworkRules(target)
  } else if (message.type === 'open-options') {
    operation = chrome.runtime.openOptionsPage()
  } else {
    return false
  }

  operation.then((data) => sendResponse({ ok: true, data }), () => sendResponse({ ok: false }))
  return true
})

chrome.runtime.onStartup.addListener(connectNativeHost)
chrome.runtime.onInstalled.addListener(() => {
  createContextMenu()
  connectNativeHost()
})

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || tab?.id === undefined) return

  const pageUrl = info.pageUrl || tab.url
  const sourcePath = pageUrl && await readPageSourcePath(tab.id, pageUrl)
  if (!sourcePath) {
    await showCopyFailure(tab.id, '复制失败，无法读取当前页面的 Vue 源码路径')
    return
  }

  try {
    await copyText(sourcePath)
  } catch (error) {
    console.error('Could not copy the current source path.', error)
    await showCopyFailure(tab.id, '复制失败，无法写入剪贴板')
  }
})
