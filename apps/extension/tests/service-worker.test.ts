import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { bundle } from './bundle.ts'

type ClickMenu = (info: { menuItemId: string; pageUrl: string }, tab: { id: number }) => Promise<void>

test('copy menu copies the page component path or shows why it failed', async () => {
  const pageUrl = 'http://localhost:8086/project-management/project-plan'
  const copied: string[] = []
  const notices: string[] = []
  let clickMenu: ClickMenu | undefined
  let componentPath: string | undefined = './src\\views\\updated-plan.vue'
  let injectionError: Error | undefined
  let clipboardResult: { ok: boolean; error?: string } = { ok: true }

  const chrome = {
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
