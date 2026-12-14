import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeNativeMessages, encodeNativeMessage } from '../src/index.ts'

test('Native Messaging frames round-trip split and consecutive JSON messages', () => {
  const first = encodeNativeMessage({ id: 'first', text: '界' })
  const second = encodeNativeMessage({ id: 'second' })
  const split = first.subarray(0, 3)
  const partial = decodeNativeMessages(split)

  assert.deepEqual(partial.messages, [])
  assert.equal(partial.remainder.length, 3)

  const completed = decodeNativeMessages(Buffer.concat([
    partial.remainder,
    first.subarray(3),
    second,
  ]))
  assert.deepEqual(completed.messages, [{ id: 'first', text: '界' }, { id: 'second' }])
  assert.equal(completed.remainder.length, 0)
})

test('Native Messaging response frames reject payloads over Chrome’s 1 MiB limit', () => {
  assert.throws(
    () => encodeNativeMessage({ text: 'x'.repeat(1024 * 1024) }),
    /exceeds 1 MiB/,
  )
})
