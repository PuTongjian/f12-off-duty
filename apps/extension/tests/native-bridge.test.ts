import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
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

test('requests list resolves the focused active page and filters retained route summaries', async () => {
  let onNativeMessage: ((message: unknown) => void) | undefined
  let runtimeListener: ((message: unknown, sender: unknown, respond: (value: unknown) => void) => boolean) | undefined
  let startup: (() => void) | undefined
  const posted: unknown[] = []
  const location = { href: 'http://localhost/app?tab=two#current' }
  const row = (id: number, pageUrl: string, url: string) => ({
    id, kind: 'fetch', method: 'GET', status: 200, pageUrl, url, startedAt: id, detailRef: `doc:${id}`,
  })
  const rows = [row(1, 'http://localhost/app?tab=one#old', 'http://localhost/api/keep'),
    row(2, location.href, 'http://localhost/api/keep')]
  const chrome = {
    runtime: {
      onStartup: { addListener(listener: () => void) { startup = listener } }, onInstalled: { addListener() {} },
      onMessage: { addListener(listener: typeof runtimeListener) { runtimeListener = listener } },
      connectNative() { return {
        onMessage: { addListener(listener: (message: unknown) => void) { onNativeMessage = listener } },
        onDisconnect: { addListener() {} }, postMessage(message: unknown) { posted.push(message) },
      } }, getManifest: () => ({ version: '1.1.0' }),
    },
    windows: { async getLastFocused() { return { id: 8 } } },
    tabs: { async query(options: unknown) { assert.equal(JSON.stringify(options), JSON.stringify({ active: true, windowId: 8 })); return [{ id: 17, url: location.href }] } },
    scripting: { async executeScript(options: { target: unknown; world: string; args: unknown[]; func: (query: { pageUrl?: string; urlContains?: string; order: 'asc' | 'desc' }) => unknown }) {
      assert.equal(JSON.stringify(options.target), JSON.stringify({ tabId: 17, frameIds: [0] }))
      assert.equal(options.world, 'MAIN')
      return [{ documentId: 'document-17', result: options.func(options.args[0] as { pageUrl?: string; urlContains?: string; order: 'asc' | 'desc' }) }]
    } },
    contextMenus: { removeAll(callback: () => void) { callback() }, create() {}, onClicked: { addListener() {} } },
  }
  const context = { chrome, console, location, setTimeout: () => 1 }
  Object.defineProperty(context, Symbol.for('copy-source-path-extension.network-records'), {
    value: {
      list(query: { pageUrl?: string; urlContains?: string; order: 'asc' | 'desc' }) {
        const filtered = rows.filter((row) => row.pageUrl === query.pageUrl &&
          row.url.toLowerCase().includes((query.urlContains ?? '').toLowerCase()))
        filtered.sort((left, right) => {
          const timeDifference = left.startedAt - right.startedAt
          return timeDifference === 0 ? left.id - right.id : query.order === 'asc' ? timeDifference : -timeDifference
        })
        return { revision: 1, rows: filtered }
      },
    },
  })
  runInNewContext(await bundle('service-worker', 'esm'), context)
  startup?.()
  const response = new Promise<unknown>((resolve) => {
    onNativeMessage?.({ version: 1, id: 'list-1', type: 'requests-list', pageUrl: 'http://localhost/app?tab=one#old', url: 'API', order: 'asc' })
    setTimeout(() => resolve(posted[0]), 10)
  })
  assert.equal(typeof runtimeListener, 'function')
  const result = await response as { ok: boolean; pageUrl: string; match: string; requests: typeof rows }
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.pageUrl, location.href)
  assert.equal(result.match, 'page-url')
  assert.deepEqual(result.requests.map(({ id }) => id), [1])
  assert.equal(result.requests[0].detailRef, 'document-17:1')

  const exactResponse = new Promise<unknown>((resolve) => {
    onNativeMessage?.({ version: 1, id: 'list-2', type: 'requests-list', order: 'desc' })
    setTimeout(() => resolve(posted[1]), 10)
  })
  const exact = await exactResponse as { ok: boolean; match: string; requests: typeof rows }
  assert.equal(exact.ok, true)
  assert.equal(exact.match, 'exact')
  assert.deepEqual(exact.requests.map(({ id }) => id), [2])
})
