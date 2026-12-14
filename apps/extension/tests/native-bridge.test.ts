import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import type { ExtensionMessage, HostMessage } from '@fod/protocol'
import type { RequestEntry, RequestListQuery } from '../src/network-types.ts'
import { bundle } from './bundle.ts'

test('service worker connects the native host on startup and reconnects after disconnect', async () => {
  const timers: { callback: () => void; delay: number }[] = []
  type MockPort = {
    messages: ((message: unknown) => void)[]
    disconnects: (() => void)[]
    posted: unknown[]
  }
  const ports: MockPort[] = []
  let connectAttempts = 0
  let failFirstConnect = true
  const listeners: { startup?: () => void; installed?: () => void } = {}
  const chrome = {
    runtime: {
      onStartup: { addListener(listener: () => void) { listeners.startup = listener } },
      onInstalled: { addListener(listener: () => void) { listeners.installed = listener } },
      onMessage: { addListener() {} },
      connectNative(name: string) {
        connectAttempts++
        if (failFirstConnect) {
          failFirstConnect = false
          throw new Error('Native host is not registered yet.')
        }
        assert.equal(name, 'com.f12offduty.host')
        const port: MockPort = { messages: [], disconnects: [], posted: [] }
        ports.push(port)
        return {
          onMessage: { addListener(listener: (message: unknown) => void) { port.messages.push(listener) } },
          onDisconnect: { addListener(listener: () => void) { port.disconnects.push(listener) } },
          postMessage(message: unknown) { port.posted.push(message) },
        }
      },
      getManifest: () => ({ version: '1.1.0' }),
    },
    contextMenus: {
      onClicked: { addListener() {} },
    },
    tabs: { onActivated: { addListener() {} } },
    windows: { onFocusChanged: { addListener() {} } },
  }
  const source = await bundle('service-worker', 'esm')
  runInNewContext(source, {
    chrome,
    console,
    setTimeout(callback: () => void, delay: number) {
      timers.push({ callback, delay })
      return timers.length as unknown as ReturnType<typeof setTimeout>
    },
  })

  listeners.startup?.()
  listeners.startup?.()
  assert.equal(connectAttempts, 1)
  assert.equal(timers[0].delay, 250)
  timers[0].callback()
  assert.equal(connectAttempts, 2)
  assert.equal(ports.length, 1)
  ports[0].messages[0]({ version: 1, id: 'health-1', type: 'health-check' })
  assert.equal(JSON.stringify(ports[0].posted), JSON.stringify([{
    version: 1,
    id: 'health-1',
    type: 'health-result',
    host: true,
    extensionConnected: true,
    extensionVersion: '1.1.0',
  }]))

  ports[0].disconnects[0]()
  assert.equal(timers[1].delay, 250)
  timers[1].callback()
  assert.equal(connectAttempts, 3)
  assert.equal(ports.length, 2)

  ports[1].disconnects[0]()
  assert.equal(timers[2].delay, 500)
  timers[2].callback()
  assert.equal(connectAttempts, 4)
  assert.equal(ports.length, 3)
})

test('native request queries filter the active page and bind each detail reference to its scope and document', async () => {
  let onNativeMessage: ((message: HostMessage) => void) | undefined
  let onActivated: ((info: { tabId: number; windowId: number }) => void) | undefined
  let onFocusChanged: ((windowId: number) => void) | undefined
  let startup: (() => void) | undefined
  let reply: ((message: ExtensionMessage) => void) | undefined
  let activeTabId = 17
  let focusedWindowId = 8
  let documentId = 'document-17'
  const reads: number[] = []
  const location = { href: 'http://localhost/app?tab=two#current' }
  const oldPage = 'http://localhost/app?tab=one#old'
  const row = (id: number, pageUrl: string): RequestEntry => ({
    id, kind: 'fetch', method: 'POST', status: 200, pageUrl, url: 'http://localhost/api/keep', startedAt: id,
    headers: { 'x-app': 'orders' }, request: { text: '{"id":1}', truncated: false },
    response: { text: '{"data":', truncated: true },
  })
  const rows = new Map([[1, row(1, oldPage)], [2, row(2, location.href)]])
  const chrome = {
    runtime: {
      onStartup: { addListener(listener: () => void) { startup = listener } }, onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
      connectNative() { return {
        onMessage: { addListener(listener: typeof onNativeMessage) { onNativeMessage = listener } },
        onDisconnect: { addListener() {} }, postMessage(message: ExtensionMessage) { reply?.(message) },
      } }, getManifest: () => ({ version: '1.1.0' }),
    },
    windows: {
      async getLastFocused() { return { id: focusedWindowId } },
      onFocusChanged: { addListener(listener: typeof onFocusChanged) { onFocusChanged = listener } },
    },
    tabs: {
      async query(options: unknown) {
        assert.equal(JSON.stringify(options), JSON.stringify({ active: true, windowId: focusedWindowId }))
        return [{ id: activeTabId, url: location.href }]
      },
      onActivated: { addListener(listener: typeof onActivated) { onActivated = listener } },
    },
    scripting: { async executeScript(options: {
      target: chrome.scripting.InjectionTarget; world: string; args: unknown[]; func: Function
    }) {
      assert.equal(options.target.tabId, activeTabId)
      assert.equal(options.world, 'MAIN')
      if (typeof options.args[0] === 'number') {
        assert.equal(options.target.frameIds, undefined)
        const [targetDocument] = Array.from(options.target.documentIds ?? [])
        if (targetDocument !== documentId) throw new Error('No document with the requested ID')
      } else {
        assert.deepEqual(Array.from(options.target.frameIds ?? []), [0])
      }
      const result = runInNewContext(`(${options.func})(...args)`, { ...context, args: options.args,
        [Symbol.for('copy-source-path-extension.network-records')]: records,
        [Symbol.for('copy-source-path-extension.network-get')]: get,
      })
      return [{ documentId, result }]
    } },
    contextMenus: { removeAll(callback: () => void) { callback() }, create() {}, onClicked: { addListener() {} } },
  }
  const context = { chrome, console, location, crypto: { randomUUID }, setTimeout: () => 1 }
  const records = {
    list(query: RequestListQuery) {
      const summaries = Array.from(rows.values())
        .filter((row) => row.pageUrl === query.pageUrl && row.url.toLowerCase().includes((query.urlContains ?? '').toLowerCase()))
        .map(({ id, kind, method, status, url, pageUrl, startedAt }) => ({ id, kind, method, status, url, pageUrl, startedAt }))
      return { revision: 1, rows: summaries }
    },
  }
  function get(id: number) {
    reads.push(id)
    return rows.get(id) ?? null
  }
  runInNewContext(await bundle('service-worker', 'esm'), context)
  startup?.()
  const send = (message: HostMessage) => new Promise<ExtensionMessage>((resolve) => {
    assert.ok(onNativeMessage)
    reply = (value) => resolve(JSON.parse(JSON.stringify(value)))
    onNativeMessage(message)
  })
  const list = async (pageUrl?: string) => {
    const result = await send({ version: 1, id: 'list', type: 'requests-list', order: 'desc', pageUrl, url: 'API' })
    assert.ok(result.type === 'requests-list-result' && result.ok, JSON.stringify(result))
    return result
  }
  const show = (ref: string) => send({ version: 1, id: 'show', type: 'requests-show', ref })
  const assertStale = async (ref: string) => {
    const result = await show(ref)
    assert.ok(result.type === 'requests-show-result' && !result.ok)
    assert.equal(result.error, 'stale-reference')
  }

  const exactPage = location.href
  const retained = await list(oldPage)
  const exact = await list()
  const explicit = await list(exactPage)
  const [retainedRequest] = retained.requests
  const [exactRequest] = exact.requests
  const [explicitRequest] = explicit.requests
  assert.equal(retained.pageUrl, exactPage)
  assert.equal(retained.match, 'page-url')
  assert.deepEqual(retained.requests.map(({ id }) => id), [1])
  assert.equal(exact.match, 'exact')
  assert.deepEqual(exact.requests.map(({ id }) => id), [2])
  assert.notEqual(exactRequest.detailRef, explicitRequest.detailRef)
  assert.deepEqual(reads, [])

  const details = await show(retainedRequest.detailRef)
  assert.ok(details.type === 'requests-show-result' && details.ok)
  assert.equal(details.pageUrl, exactPage)
  assert.equal(details.match, 'page-url')
  assert.deepEqual(details.request, {
    ...retainedRequest,
    headers: { status: 'available', values: { 'x-app': 'orders' } },
    request: { status: 'available', text: '{"id":1}' },
    response: { status: 'truncated', text: '{"data":' },
  })
  assert.deepEqual(reads, [1])

  location.href = `${exactPage}-changed`
  await assertStale(exactRequest.detailRef)
  const explicitDetails = await show(explicitRequest.detailRef)
  assert.ok(explicitDetails.type === 'requests-show-result' && explicitDetails.ok)
  assert.equal(explicitDetails.request.id, 2)
  assert.equal(explicitDetails.pageUrl, location.href)

  for (const [request, response] of [['none', 'pending'], ['unsupported', 'unavailable']] as const) {
    rows.set(2, { ...row(2, exactPage), status: null, headers: {}, request, response })
    const result = await show(explicitRequest.detailRef)
    assert.ok(result.type === 'requests-show-result' && result.ok)
    assert.equal(result.request.status, null)
    assert.deepEqual(result.request.headers, { status: 'none', values: {} })
    assert.deepEqual(result.request.request, { status: request })
    assert.deepEqual(result.request.response, { status: response })
  }

  rows.set(1, { ...row(1, oldPage), url: 'http://localhost/other' })
  await assertStale(retainedRequest.detailRef)
  rows.set(1, row(1, oldPage))
  rows.delete(1)
  await assertStale(retainedRequest.detailRef)
  rows.clear()
  await assertStale(explicitRequest.detailRef)

  location.href = exactPage
  rows.set(2, row(2, exactPage))
  const beforeReload = (await list()).requests[0].detailRef
  documentId = 'document-17-reloaded'
  const readsBeforeReload = reads.length
  await assertStale(beforeReload)
  assert.equal(reads.length, readsBeforeReload)

  const beforeSwitch = (await list()).requests[0].detailRef
  activeTabId = 18
  await assertStale(beforeSwitch)
  assert.equal(reads.length, readsBeforeReload)
  assert.ok(onActivated)
  onActivated({ tabId: 18, windowId: 8 })
  activeTabId = 17
  await assertStale(beforeSwitch)

  const beforeFocusChange = (await list()).requests[0].detailRef
  assert.ok(onFocusChanged)
  onFocusChanged(9)
  await assertStale(beforeFocusChange)
  focusedWindowId = 9
  await assertStale(beforeFocusChange)

  await assertStale('document-17:2')
})
