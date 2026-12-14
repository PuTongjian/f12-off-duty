import { readNetworkRules } from './network-rules.ts'
import {
  PROTOCOL_VERSION,
  type ExtensionMessage,
  type HostMessage,
  type RequestBody,
  type RequestDetails,
  type RequestMatch,
  type RequestsListRequest,
  type RequestsShowRequest,
} from '@fod/protocol'
import type {
  CapturedBody,
  DocumentNetworkRecords,
  NetworkRecordEdit,
  NetworkRules,
  ReadRequest,
  ReadSnapshot,
  RequestListQuery,
  SetRules,
} from './network-types.ts'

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

type DetailReference = {
  tabId: number
  windowId: number
  documentId: string
  id: number
  match: RequestMatch
  pageUrl: string
  urlContains: string
}

// Keep recent references in the worker without embedding tab or query data in the tokens.
const DETAIL_REFERENCE_LIMIT = 500
const detailReferences = new Map<string, DetailReference>()
const NO_QUERYABLE_PAGE = {
  ok: false,
  error: 'no-queryable-page',
  message: 'There is no queryable local page in the focused window.',
} as const
const STALE_REFERENCE = {
  ok: false,
  error: 'stale-reference',
  message: 'This request reference is no longer valid. Run fod requests list --json again.',
} as const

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
      const request = message as Partial<HostMessage>
      if (typeof request.id !== 'string') return
      const envelope = { version: PROTOCOL_VERSION, id: request.id }
      const reply = (result: ExtensionMessage) => {
        if (nativePort === port) port.postMessage(result)
      }
      if (request.type === 'requests-list') {
        void listRequests(request).catch(() => NO_QUERYABLE_PAGE).then((result) => {
          reply({ ...envelope, type: 'requests-list-result', ...result })
        })
        return
      }
      if (request.type === 'requests-show') {
        void showRequest(request).catch(() => STALE_REFERENCE).then((result) => {
          reply({ ...envelope, type: 'requests-show-result', ...result })
        })
        return
      }
      if (request.type !== 'health-check') return
      reconnectDelay = 250
      reply({
        ...envelope,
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

async function getActiveLocalTab() {
  const focused = await chrome.windows.getLastFocused()
  if (focused.id === undefined) return null
  const [tab] = await chrome.tabs.query({ active: true, windowId: focused.id })
  if (tab?.id === undefined || !/^http:\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/.test(tab.url ?? '')) {
    return null
  }
  return { tabId: tab.id, windowId: focused.id }
}

async function listRequests(request: Partial<RequestsListRequest>) {
  const active = await getActiveLocalTab()
  if (!active) return NO_QUERYABLE_PAGE
  const pageUrl = request.pageUrl || undefined
  const urlContains = request.url?.toLowerCase() ?? ''
  const match: RequestMatch = pageUrl === undefined ? 'exact' : 'page-url'
  const [{ result, documentId } = {}] = await chrome.scripting.executeScript({
    target: { tabId: active.tabId, frameIds: [0] },
    world: 'MAIN',
    args: [{ pageUrl, urlContains, order: request.order ?? 'desc' }],
    func: (query: RequestListQuery) => {
      const records = (globalThis as typeof globalThis & Record<symbol, DocumentNetworkRecords | undefined>)
        [Symbol.for('copy-source-path-extension.network-records')]
      return {
        pageUrl: location.href,
        rows: records?.list({
          pageUrl: query.pageUrl ?? location.href,
          urlContains: query.urlContains,
          order: query.order,
        }).rows ?? [],
      }
    },
  })
  if (!result || !documentId) return { ok: false as const, error: 'no-queryable-page' as const, message: 'The active page is unavailable.' }
  const requests = result.rows.map((row) => {
    const detailRef = crypto.randomUUID()
    detailReferences.set(detailRef, {
      ...active, documentId, id: row.id, match, pageUrl: pageUrl ?? result.pageUrl, urlContains,
    })
    return { ...row, detailRef }
  })
  for (const ref of detailReferences.keys()) {
    if (detailReferences.size <= DETAIL_REFERENCE_LIMIT) break
    detailReferences.delete(ref)
  }
  return { ok: true as const, pageUrl: result.pageUrl, match, requests }
}

async function showRequest(request: Partial<RequestsShowRequest>) {
  if (request.version !== PROTOCOL_VERSION) {
    return { ok: false as const, error: 'protocol-version' as const, message: `Expected protocol version ${PROTOCOL_VERSION}.` }
  }
  if (typeof request.ref !== 'string' || request.ref.length === 0) {
    return { ok: false as const, error: 'invalid-request' as const, message: 'A request reference is required.' }
  }

  const reference = detailReferences.get(request.ref)
  if (!reference) return STALE_REFERENCE
  const { tabId, windowId, documentId, id, match, pageUrl, urlContains } = reference
  const isActive = async () => {
    const active = await getActiveLocalTab()
    return active?.tabId === tabId && active.windowId === windowId
  }
  if (!await isActive()) return STALE_REFERENCE
  const result = await readRequestSnapshot({ tabId, documentIds: [documentId] }, id)
  const entry = result?.entry
  if (!result || !entry || entry.id !== id || entry.pageUrl !== pageUrl ||
      !entry.url.toLowerCase().includes(urlContains) || (match === 'exact' && result.pageUrl !== pageUrl)) return STALE_REFERENCE
  if (!await isActive() || !detailReferences.has(request.ref)) return STALE_REFERENCE

  const headerStatus = Object.keys(entry.headers).length ? 'available' : 'none'
  return {
    ok: true as const,
    pageUrl: result.pageUrl,
    match,
    request: {
      ...entry,
      detailRef: request.ref,
      headers: { status: headerStatus, values: entry.headers },
      request: describeBody(entry.request),
      response: describeBody(entry.response),
    } satisfies RequestDetails,
  }
}

function describeBody(body: CapturedBody): RequestBody {
  return typeof body === 'string' ? { status: body } : {
    status: body.truncated ? 'truncated' : 'available',
    text: body.text,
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

async function readNetworkSnapshot(target: NetworkTarget, revision: number | null) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target,
    world: 'MAIN',
    func: (revision: number | null) => (
      (globalThis as typeof globalThis & Record<symbol, ReadSnapshot | undefined>)
        [Symbol.for('copy-source-path-extension.network')]?.(revision)
    ),
    args: [revision],
  })
  if (!result) throw new Error('Network capture is unavailable.')
  return result
}

async function readRequestSnapshot(target: NetworkTarget, id: number) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target,
    world: 'MAIN',
    func: (requestId: number) => ({
      pageUrl: location.href,
      entry: (globalThis as typeof globalThis & Record<symbol, ReadRequest | undefined>)
        [Symbol.for('copy-source-path-extension.network-get')]?.(requestId) ?? null,
    }),
    args: [id],
  })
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

async function editNetworkRecords(target: NetworkTarget, edit: NetworkRecordEdit) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target,
    world: 'MAIN',
    func: (edit: NetworkRecordEdit) => {
      const records = (globalThis as typeof globalThis & Record<symbol, DocumentNetworkRecords | undefined>)
        [Symbol.for('copy-source-path-extension.network-records')]
      return edit.type === 'remove' ? records?.remove(edit.id) : records?.clear()
    },
    args: [edit],
  })
  if (typeof result !== 'boolean') throw new Error('Network capture is unavailable.')
  return result
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'network-panel' || sender.frameId !== 0 ||
      sender.tab?.id === undefined || !sender.documentId ||
      !/^http:\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/.test(sender.url ?? '')) return false

  connectNativeHost()
  const target: NetworkTarget = { tabId: sender.tab.id, documentIds: [sender.documentId] }
  let operation: Promise<unknown>
  if (message.type === 'snapshot' &&
      (message.revision === null || Number.isSafeInteger(message.revision))) {
    operation = readNetworkSnapshot(target, message.revision)
  } else if (message.type === 'remove' && Number.isSafeInteger(message.id) && message.id > 0) {
    operation = editNetworkRecords(target, { type: 'remove', id: message.id })
  } else if (message.type === 'clear') {
    operation = editNetworkRecords(target, { type: 'clear' })
  } else if (message.type === 'get' && Number.isSafeInteger(message.id) && message.id > 0) {
    operation = readRequestSnapshot(target, message.id).then((result) => result?.entry ?? null)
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

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  for (const [ref, reference] of detailReferences) {
    if (reference.windowId === windowId && reference.tabId !== tabId) detailReferences.delete(ref)
  }
})

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return
  for (const [ref, reference] of detailReferences) {
    if (reference.windowId !== windowId) detailReferences.delete(ref)
  }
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
