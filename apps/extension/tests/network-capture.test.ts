import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createContext, runInContext } from 'node:vm'
import type { NetworkSnapshot } from '../src/network-types.ts'
import { bundle } from './bundle.ts'

test('capture keeps 50 starts, preserves the original fetch, and never restores evicted bodies', async () => {
  const source = await bundle('network-capture', 'iife')
  let finishSlowRequest!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { finishSlowRequest = resolve })
  const response = new Response('界'.repeat(50_000), {
    headers: { 'content-type': 'text/plain' },
  })
  const original = Promise.resolve(response)
  const context = createContext({
    document: { baseURI: 'http://localhost:8086/' },
    fetch: (url: string | Request) => {
      if (url === '/slow') return pending
      return url instanceof Request ? original : Promise.resolve(new Response('ok'))
    },
    XMLHttpRequest: class {},
    Headers,
    Request,
    TextDecoder,
    TextEncoder,
    URL,
    structuredClone,
  })
  Object.defineProperty(context, Symbol.for('copy-source-path-extension.network'), {
    value: undefined,
    configurable: true,
  })
  runInContext(source, context)

  const snapshot = (): NetworkSnapshot => runInContext(
    "globalThis[Symbol.for('copy-source-path-extension.network')](null, null)", context,
  )
  assert.equal(context.fetch('/slow'), pending)
  // Fill the buffer without waiting for the oldest request.
  for (let index = 0; index < 49; index++) context.fetch('/item-' + index)
  const request = new Request('http://localhost:8086/final', {
    method: 'POST',
    body: '{"name":"首屏"}',
  })
  assert.equal(context.fetch(request), original)
  assert.equal(await request.text(), '{"name":"首屏"}')
  assert.equal(await response.text(), '界'.repeat(50_000))

  finishSlowRequest(new Response('evicted'))
  await setImmediate()

  const result = snapshot()
  assert.ok(result.rows && result.selected)
  assert.equal(result.rows.length, 50)
  assert.equal(result.rows.at(-1)?.url, 'http://localhost:8086/item-0')
  assert.ok(typeof result.selected.request === 'object' && typeof result.selected.response === 'object')
  assert.equal(result.selected.request.text, '{"name":"首屏"}')
  assert.equal(result.selected.response.truncated, true)
  assert.equal(result.selected.response.text, '界'.repeat(43_690))
})
