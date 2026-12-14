import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { act } from 'react'
import { Window } from 'happy-dom'
import type { RequestEntry, RequestRow } from '../src/network-types.ts'

async function withPanelDOM(run: (browser: Window) => Promise<void>) {
  const browser = new Window({ url: 'http://localhost:8086/orders?shop=1' })
  const keys = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'chrome', 'fodNetworkRules']
  const previous = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: browser },
    document: { configurable: true, value: browser.document },
    navigator: { configurable: true, value: browser.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  })

  try {
    await run(browser)
  } finally {
    await browser.happyDOM.abort()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('request list renders request metadata and updates when the request completes', () =>
  withPanelDOM(async (browser) => {
    const { createRoot } = await import('react-dom/client')
    const { RequestList } = await import('../src/network-panel-app.tsx')
    const container = browser.document.createElement('div')
    browser.document.body.append(container)
    const root = createRoot(container as unknown as Element)
    const row: RequestRow = {
      id: 12,
      kind: 'fetch',
      method: 'POST',
      url: 'http://localhost:8086/api/orders',
      pageUrl: 'http://localhost:8086/orders?shop=1',
      startedAt: 1_700_000_000_000,
      status: null,
    }

    await act(async () => root.render(
      React.createElement(RequestList, {
        rows: [row], selectedId: 12, onSelect() {}, onRemove() {}, onCopyRequest() {},
      }),
    ))

    const item = container.querySelector('button.request')
    assert.ok(item)
    assert.match(item.textContent ?? '', /POST/)
    assert.match(item.textContent ?? '', /等待中/)
    assert.match(item.textContent ?? '', /api\/orders/)
    assert.match(item.textContent ?? '', /orders\?shop=1/)
    assert.equal(item.getAttribute('aria-current'), 'true')

    await act(async () => root.render(
      React.createElement(RequestList, {
        rows: [{ ...row, status: 201 }],
        selectedId: 12,
        onSelect() {},
        onRemove() {},
        onCopyRequest() {},
      }),
    ))

    assert.match(item.textContent ?? '', /201/)
    assert.equal(container.querySelectorAll('li').length, 1)
    await act(async () => root.unmount())
  }),
)

test('panel searches and sorts requests, deletes from both row controls, and clears hidden records', () =>
  withPanelDOM(async (browser) => {
    const urls = ['/api/Orders/second', '/api/Settings', '/api/Orders/first', '/api/Health']
    let rows: RequestRow[] = urls.map((path, index) => ({
      id: urls.length - index,
      kind: 'fetch',
      method: 'GET',
      url: new URL(path, browser.location.href).href,
      pageUrl: browser.location.href,
      startedAt: index === 0 ? 2 : 1,
      status: 200,
    }))
    let revision = 1
    const removedIds: number[] = []
    let clearedIds: number[] = []
    Object.defineProperties(globalThis, {
      chrome: {
        configurable: true,
        value: {
          runtime: {
            async sendMessage(message: { type: string; id?: number; selectedId?: number; revision?: number }) {
              switch (message.type) {
                case 'snapshot': {
                  return { ok: true, data: message.revision === revision ? { revision } : { rows, revision } }
                }
                case 'remove':
                  assert.ok(message.id)
                  removedIds.push(message.id)
                  rows = rows.filter((row) => row.id !== message.id)
                  break
                case 'clear':
                  clearedIds = rows.map((row) => row.id)
                  rows = []
                  break
                default:
                  assert.fail(`Unexpected message: ${message.type}`)
              }
              revision++
              return { ok: true, data: true }
            },
          },
        },
      },
      fodNetworkRules: { configurable: true, value: { ready: Promise.resolve(true) } },
    })

    const { mountNetworkPanel } = await import('../src/network-panel-app.tsx')
    const container = browser.document.createElement('div')
    const host = browser.document.createElement('div')
    browser.document.body.append(host)
    const shadow = host.attachShadow({ mode: 'closed' })
    shadow.append(container)
    let unmount!: () => void
    await act(async () => { unmount = mountNetworkPanel(container as unknown as HTMLElement, () => {}) })

    try {
      const paths = () => Array.from(container.querySelectorAll('button.request'), (button) =>
        new URL(button.getAttribute('title') ?? '').pathname,
      )
      const findButton = (text: string) => {
        const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === text)
        assert.ok(button)
        return button
      }
      const search = container.querySelector('input[type="search"]')
      assert.ok(search)
      const filter = async (text: string) => {
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set
          assert.ok(setter)
          setter.call(search, text)
          search.dispatchEvent(new browser.Event('input', { bubbles: true }))
        })
      }

      assert.deepEqual(paths(), [urls[0], urls[3], urls[2], urls[1]])
      await filter('oRdeRS')
      assert.deepEqual(paths(), ['/api/Orders/second', '/api/Orders/first'])
      await act(async () => findButton('倒序').click())
      assert.deepEqual(paths(), ['/api/Orders/first', '/api/Orders/second'])
      await act(async () => findButton('正序').click())
      assert.deepEqual(paths(), ['/api/Orders/second', '/api/Orders/first'])
      await filter('')
      assert.deepEqual(paths(), [urls[0], urls[3], urls[2], urls[1]])

      const firstRow = container.querySelector('.request-row button.request')
      assert.ok(firstRow)
      const contextMenu = new browser.MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true })
      await act(async () => { firstRow.dispatchEvent(contextMenu) })
      assert.equal(contextMenu.defaultPrevented, true)
      await act(async () => findButton('删除请求').click())
      assert.deepEqual(removedIds, [4])
      assert.deepEqual(paths(), ['/api/Health', '/api/Orders/first', '/api/Settings'])

      const actions = container.querySelector('button.request-actions-button')
      assert.ok(actions instanceof browser.HTMLButtonElement)
      actions.focus()
      assert.equal(shadow.activeElement, actions)
      await act(async () => actions.click())
      const copyButton = findButton('复制请求体')
      assert.equal(shadow.activeElement, copyButton)
      await act(async () => {
        copyButton.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      assert.equal(shadow.activeElement, actions)
      assert.equal(actions.getAttribute('aria-expanded'), 'false')
      await act(async () => actions.click())
      await act(async () => findButton('删除请求').click())
      assert.deepEqual(removedIds, [4, 1])
      assert.deepEqual(paths(), ['/api/Orders/first', '/api/Settings'])

      await filter('no-matches')
      assert.deepEqual(paths(), [])
      assert.equal(findButton('清空').disabled, false)
      await act(async () => findButton('清空').click())
      assert.deepEqual([...clearedIds].sort(), [2, 3])
      assert.equal(findButton('清空').disabled, true)
      await filter('')
      assert.deepEqual(paths(), [])
    } finally {
      await act(async () => unmount())
    }
  }),
)

test('request details show headers, body states and restore focus after Escape', () =>
  withPanelDOM(async (browser) => {
    const { createRoot } = await import('react-dom/client')
    const { RequestDetails } = await import('../src/network-panel-app.tsx')
    const container = browser.document.createElement('div')
    const trigger = browser.document.createElement('button')
    browser.document.body.append(trigger, container)
    trigger.focus()
    const root = createRoot(container as unknown as Element)
    const entry: RequestEntry = {
      id: 12,
      kind: 'fetch',
      method: 'POST',
      url: 'http://localhost:8086/api/orders?with=details',
      pageUrl: 'http://localhost:8086/orders?shop=1',
      startedAt: 1_700_000_000_000,
      status: null,
      headers: { 'x-trace': 'custom' },
      request: 'pending',
      response: { text: '{"data":{"ok":true}}', truncated: true },
    }
    function Harness() {
      const [open, setOpen] = React.useState(true)
      return open ? React.createElement(RequestDetails, {
        entry,
        onClose: () => setOpen(false),
        onCopy() {},
        feedback: '',
      }) : null
    }

    await act(async () => root.render(React.createElement(Harness)))
    const dialog = container.querySelector('[role="dialog"]')
    assert.ok(dialog)
    assert.equal(browser.document.activeElement, dialog)
    assert.match(dialog.textContent ?? '', /请求头（应用设置）/)
    assert.match(dialog.textContent ?? '', /x-trace/)
    assert.match(dialog.textContent ?? '', /请求体/)
    assert.match(dialog.textContent ?? '', /正在读取/)
    assert.match(dialog.textContent ?? '', /响应体/)
    assert.match(dialog.textContent ?? '', /已截断/)

    await act(async () => {
      browser.document.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(container.querySelector('[role="dialog"]'), null)
    assert.equal(browser.document.activeElement, trigger)
    await act(async () => root.unmount())
  }),
)
