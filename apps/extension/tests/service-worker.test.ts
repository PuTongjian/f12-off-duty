import assert from 'node:assert/strict'
import test from 'node:test'
import { createContext, runInContext, runInNewContext } from 'node:vm'
import type { DocumentNetworkRecords, NetworkRecordEdit } from '../src/network-types.ts'
import { bundle } from './bundle.ts'

type ClickMenu = (info: { menuItemId: string; pageUrl: string }, tab: { id: number }) => Promise<void>

test('panel edits run only in the sending top-level document', async () => {
  type Edit = NetworkRecordEdit & { target: 'network-panel' }
  type Reply = { ok: boolean; data?: boolean }
  type Listen = (message: Edit, sender: chrome.runtime.MessageSender, respond: (reply: Reply) => void) => boolean
  let listen: Listen | undefined
  const ids = new Set([1, 2])
  const records: Pick<DocumentNetworkRecords, 'remove' | 'clear'> = {
    remove: (id) => ids.delete(id),
    clear() {
      const changed = ids.size > 0
      ids.clear()
      return changed
    },
  }
  const page = createContext({})
  Object.defineProperty(page, Symbol.for('copy-source-path-extension.network-records'), { value: records })
  const chrome = {
    contextMenus: { onClicked: { addListener() {} } },
    tabs: { onActivated: { addListener() {} } },
    windows: { onFocusChanged: { addListener() {} } },
    runtime: {
      connectNative: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }),
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(listener: Listen) { listen = listener } },
    },
    scripting: {
      async executeScript({ target, world, args, func }: {
        target: chrome.scripting.InjectionTarget; world: string; args: unknown[]; func: Function
      }) {
        assert.equal(target.tabId, 42)
        assert.deepEqual(Array.from(target.documentIds ?? []), ['document-1'])
        assert.equal(world, 'MAIN')
        const call = runInContext(`(${func})`, page)
        return [{ result: call(...args) }]
      },
    },
  }
  runInNewContext(await bundle('service-worker', 'esm'), { chrome })
  assert.ok(listen)
  const onMessage = listen
  const sender = {
    tab: { id: 42 } as chrome.tabs.Tab,
    documentId: 'document-1',
    frameId: 0,
    url: 'http://127.0.0.1:8086/orders',
  }
  const send = (edit: NetworkRecordEdit) => new Promise<Reply>((resolve) => {
    assert.equal(onMessage({ target: 'network-panel', ...edit }, sender, resolve), true)
  })
  const ignore = { target: 'network-panel', type: 'clear' } as const
  assert.equal(onMessage(ignore, { ...sender, frameId: 1 }, () => assert.fail()), false)
  assert.equal(onMessage(ignore, { ...sender, documentId: undefined }, () => assert.fail()), false)
  assert.equal(onMessage({ ...ignore, type: 'remove', id: 0 }, sender, () => assert.fail()), false)
  assert.equal((await send({ type: 'remove', id: 2 })).data, true)
  const missing = await send({ type: 'remove', id: 2 })
  assert.equal(missing.ok, true)
  assert.equal(missing.data, false)
  assert.deepEqual(Array.from(ids), [1])
  assert.equal((await send({ type: 'clear' })).data, true)
  assert.equal(ids.size, 0)
})

test('copy menu copies the page component path or shows why it failed', async () => {
  const pageUrl = 'http://localhost:8086/project-management/project-plan'
  const copied: string[] = []
  const notices: string[] = []
  let clickMenu: ClickMenu | undefined
  let componentPath: string | undefined = './src\\views\\updated-plan.vue'
  let injectionError: Error | undefined
  let clipboardResult: { ok: boolean; error?: string } = { ok: true }

  const chrome = {
    tabs: { onActivated: { addListener() {} } },
    windows: { onFocusChanged: { addListener() {} } },
    contextMenus: {
      onClicked: { addListener(listener: ClickMenu) { clickMenu = listener } },
    },
    runtime: {
      getURL: (path: string) => path,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
      getContexts: async () => [{}],
      sendMessage: async (message: { type: string; text: string }) => {
        assert.equal(message.type, 'copy-to-clipboard')
        copied.push(message.text)
        return clipboardResult
      },
    },
    scripting: {
      async executeScript({ target, world, args, func }: {
        target: chrome.scripting.InjectionTarget; world: string; args: unknown[]; func: Function
      }) {
        assert.deepEqual({ ...target }, { tabId: 42 })
        if (world === 'ISOLATED') {
          const notice = {
            style: {},
            textContent: '',
            setAttribute(name: string, value: string) {
              assert.equal(name, 'role')
              assert.equal(value, 'alert')
            },
          }
          runInNewContext(`(${func})(...args)`, {
            args,
            document: {
              getElementById: () => null,
              createElement: () => notice,
              documentElement: { appendChild: (element: typeof notice) => notices.push(element.textContent) },
            },
            setTimeout() {},
          })
          return []
        }

        assert.equal(world, 'MAIN')
        if (injectionError) throw injectionError

        const matched = [
          { components: { default: { __file: 'src/App.vue' } } },
          { components: { default: { __file: componentPath } } },
        ]
        const $router = { currentRoute: { value: { matched } } }
        const app = { config: { globalProperties: { $router } } }
        const result = runInNewContext(`(${func})(...args)`, {
          args,
          location: { href: pageUrl },
          document: { querySelector: (selector: string) => selector === '#app' ? { __vue_app__: app } : null },
        })
        return [{ result }]
      },
    },
  }
  let errors = 0
  runInNewContext(await bundle('service-worker', 'esm'), {
    chrome,
    console: { debug() {}, error() { errors++ } },
  })
  const click = () => {
    assert.ok(clickMenu)
    return clickMenu({ menuItemId: 'copy-current-source-path', pageUrl }, { id: 42 })
  }

  await click()
  assert.deepEqual(copied, ['src/views/updated-plan.vue'])
  assert.deepEqual(notices, [])

  componentPath = undefined
  await click()
  assert.deepEqual(notices, ['复制失败，无法读取当前页面的 Vue 源码路径'])

  componentPath = 'src/../outside.vue'
  await click()
  assert.equal(notices.length, 2)

  injectionError = new Error('Script injection failed')
  await click()
  assert.equal(notices.length, 3)
  assert.equal(copied.length, 1)

  injectionError = undefined
  componentPath = 'src/views/updated-plan.vue'
  clipboardResult = { ok: false, error: 'Clipboard rejected the write' }
  await click()
  assert.equal(notices.at(-1), '复制失败，无法写入剪贴板')
  assert.equal(copied.length, 2)
  assert.equal(errors, 1)
})
