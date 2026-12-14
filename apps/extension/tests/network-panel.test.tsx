import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { act } from 'react'
import { Window } from 'happy-dom'
import type { RequestRow } from '../src/network-types.ts'

test('request list renders request metadata and updates when the request completes', async () => {
  const browser = new Window({ url: 'http://localhost:8086/orders?shop=1' })
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousNavigator = globalThis.navigator
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previousActFlag = globals.IS_REACT_ACT_ENVIRONMENT
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: browser },
    document: { configurable: true, value: browser.document },
    navigator: { configurable: true, value: browser.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  })

  try {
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
      React.createElement(RequestList, { rows: [row], selectedId: 12, onSelect() {} }),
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
      }),
    ))

    assert.match(item.textContent ?? '', /201/)
    assert.equal(container.querySelectorAll('li').length, 1)
    await act(async () => root.unmount())
  } finally {
    browser.happyDOM.abort()
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: previousWindow },
      document: { configurable: true, value: previousDocument },
      navigator: { configurable: true, value: previousNavigator },
      IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: previousActFlag },
    })
  }
})
