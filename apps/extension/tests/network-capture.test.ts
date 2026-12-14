import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createContext, runInContext } from 'node:vm'
import type { NetworkSnapshot } from '../src/network-types.ts'
import { bundle } from './bundle.ts'

test('capture keeps 50 starts, their initiating page URLs and request order', async () => {
  const source = await bundle('network-capture', 'iife')
  let finishSlowRequest!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { finishSlowRequest = resolve })
  const response = new Response('界'.repeat(50_000), {
    headers: { 'content-type': 'text/plain' },
  })
  const original = Promise.resolve(response)
  const page = { baseURI: 'http://localhost:8086/', location: { href: 'http://localhost:8086/orders?shop=1' } }
  let currentTime = 1_000
  const context = createContext({
    document: page,
    location: page.location,
    Date: { now: () => currentTime++ },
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
  page.location.href = 'http://localhost:8086/settings'
  // Fill the buffer without waiting for the oldest request.
  for (let index = 0; index < 48; index++) context.fetch('/item-' + index)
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
  assert.equal(result.rows.at(-1)?.url, 'http://localhost:8086/slow')
  assert.equal(result.rows[0]?.url, 'http://localhost:8086/final')
  assert.equal(result.rows[0]?.pageUrl, 'http://localhost:8086/settings')
  assert.equal(result.rows.at(-1)?.pageUrl, 'http://localhost:8086/orders?shop=1')
  assert.deepEqual(
    result.rows.map((row) => row.startedAt),
    result.rows.map((row) => row.startedAt).slice().sort((left, right) => right - left),
  )
  assert.equal(result.rows[0]?.startedAt, 1_049)
  assert.equal(result.rows.at(-1)?.startedAt, 1_000)
  assert.ok(typeof result.selected.request === 'object' && typeof result.selected.response === 'object')
  assert.equal(result.selected.request.text, '{"name":"首屏"}')
  assert.equal(result.selected.response.truncated, true)
  assert.equal(result.selected.response.text, '界'.repeat(43_690))
})

test('requests with the same start time use their increasing id as the sort key', async () => {
  const context = createContext({
    document: { baseURI: 'http://localhost:8086/' },
    location: { href: 'http://localhost:8086/' },
    Date: { now: () => 1_000 },
    fetch: () => Promise.resolve(new Response('ok')),
    XMLHttpRequest: class {},
    Headers,
    Request,
    TextDecoder,
    TextEncoder,
    URL,
    structuredClone,
  })
  runInContext(await bundle('network-capture', 'iife'), context)
  context.fetch('/first')
  context.fetch('/second')

  const result: NetworkSnapshot = runInContext(
    "globalThis[Symbol.for('copy-source-path-extension.network')](null, null)", context,
  )

  assert.ok(result.rows)
  assert.deepEqual(Array.from(result.rows, (row) => row.url), [
    'http://localhost:8086/second',
    'http://localhost:8086/first',
  ])
  assert.deepEqual(Array.from(result.rows, (row) => row.id), [2, 1])
  assert.equal(result.rows[0]?.startedAt, result.rows[1]?.startedAt)
})
