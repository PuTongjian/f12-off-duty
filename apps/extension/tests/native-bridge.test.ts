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
