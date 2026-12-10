import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

test('copy menu copies the page component path or shows why it failed', async (t) => {
  const pageUrl = 'http://localhost:8086/project-management/project-plan'
  const copied = []
  const notices = []
  let clickMenu
  let componentPath = './src\\views\\updated-plan.vue'
  let injectionError
  let clipboardResult = { ok: true }

  globalThis.chrome = {
    contextMenus: {
      onClicked: { addListener: (listener) => (clickMenu = listener) },
    },
    runtime: {
      getURL: (path) => path,
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
      getContexts: async () => [{}],
      sendMessage: async (message) => {
        assert.equal(message.type, 'copy-to-clipboard')
        copied.push(message.text)
        return clipboardResult
      },
    },
    scripting: {
      async executeScript({ target, world, args, func }) {
        assert.deepEqual(target, { tabId: 42 })
        if (world === 'ISOLATED') {
          const notice = {
            style: {},
            setAttribute(name, value) {
              assert.equal(name, 'role')
              assert.equal(value, 'alert')
            },
          }
          runInNewContext(`(${func})(...args)`, {
            args,
            document: {
              getElementById: () => null,
              createElement: () => notice,
              documentElement: { appendChild: (element) => notices.push(element.textContent) },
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
          document: { querySelector: (selector) => selector === '#app' ? { __vue_app__: app } : null },
        })
        return [{ result }]
      },
    },
  }
  t.after(() => delete globalThis.chrome)

  t.mock.method(console, 'debug', () => {})
  const errors = t.mock.method(console, 'error', () => {})

  await import('../service-worker.js')
  const click = () => clickMenu({ menuItemId: 'copy-current-source-path', pageUrl }, { id: 42 })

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
  assert.equal(errors.mock.callCount(), 1)
})
