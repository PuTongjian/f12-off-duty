import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createContext, runInContext } from 'node:vm'
import type { DocumentNetworkRecords, NetworkSnapshot } from '../src/network-types.ts'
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

test('document record queries order tied starts by ID and match only the request URL case-insensitively', async () => {
  const location = { href: 'http://localhost:8086/first?view=1#items' }
  const context = createContext({
    document: { baseURI: 'http://localhost:8086/' },
    location,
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
  const records = readDocumentRecords(context)
  context.fetch('/API/First')
  const firstPage = location.href
  location.href = 'http://localhost:8086/first?view=2#items'
  context.fetch('/second')

  const descending = records.list({ order: 'desc' })
  assert.deepEqual(Array.from(descending.rows ?? [], (row) => row.id), [2, 1])
  const ascending = records.list({ order: 'asc' })
  assert.deepEqual(Array.from(ascending.rows ?? [], (row) => row.id), [1, 2])
  assert.equal(ascending.rows?.[0]?.startedAt, ascending.rows?.[1]?.startedAt)
  assert.deepEqual(Array.from(records.list({ order: 'desc', urlContains: 'aPi/fIR' }).rows ?? [], (row) => row.id), [1])
  assert.equal(records.list({ order: 'desc', urlContains: 'view=2' }).rows?.length, 0)
  assert.deepEqual(Array.from(records.list({ order: 'desc', pageUrl: firstPage }).rows ?? [], (row) => row.id), [1])
  assert.equal(records.list({ order: 'desc', knownRevision: descending.revision }).rows, undefined)
})

test('removal and document-wide clearing discard late responses and preserve increasing IDs', async () => {
  const resolvers = new Map<string, (response: Response) => void>()
  const location = { href: 'http://localhost:8086/orders' }
  const context = createContext({
    document: { baseURI: 'http://localhost:8086/' },
    location,
    fetch: (url: string) => new Promise<Response>((resolve) => resolvers.set(url, resolve)),
    XMLHttpRequest: class {},
    Headers,
    Request,
    TextDecoder,
    TextEncoder,
    URL,
    structuredClone,
  })
  runInContext(await bundle('network-capture', 'iife'), context)
  const records = readDocumentRecords(context)
  context.fetch('/remove')
  context.fetch('/clear')
  location.href = 'http://localhost:8086/settings'
  context.fetch('/other-page')

  const initial = records.list({ order: 'asc' })
  assert.ok(initial.rows)
  const [removed, cleared, otherPage] = initial.rows
  assert.equal(records.remove(removed.id), true)
  assert.equal(records.remove(removed.id), false)
  const remaining = records.list({ order: 'asc', knownRevision: initial.revision })
  assert.deepEqual(Array.from(remaining.rows ?? [], (row) => row.id), [cleared.id, otherPage.id])
  resolvers.get('/remove')?.(new Response('removed'))
  await setImmediate()
  assert.equal(records.list({ order: 'asc', knownRevision: remaining.revision }).rows, undefined)

  assert.equal(records.clear(), true)
  const empty = records.list({ order: 'asc', knownRevision: remaining.revision })
  assert.equal(empty.rows?.length, 0)
  assert.equal(records.clear(), false)
  assert.equal(records.list({ order: 'asc', knownRevision: empty.revision }).rows, undefined)

  context.fetch('/new')
  const fresh = records.list({ order: 'asc' })
  assert.equal(fresh.rows?.length, 1)
  assert.equal(fresh.rows[0]?.id, otherPage.id + 1)
  assert.equal(fresh.rows[0]?.status, null)
  resolvers.get('/clear')?.(new Response('cleared', { status: 201 }))
  resolvers.get('/other-page')?.(new Response('cleared on another route', { status: 202 }))
  await setImmediate()
  assert.equal(records.list({ order: 'asc', knownRevision: fresh.revision }).rows, undefined)
  assert.deepEqual(Array.from(records.list({ order: 'asc' }).rows ?? [], (row) => row.url), [
    'http://localhost:8086/new',
  ])
})

function readDocumentRecords(context: ReturnType<typeof createContext>): DocumentNetworkRecords {
  return runInContext("globalThis[Symbol.for('copy-source-path-extension.network-records')]", context)
}
