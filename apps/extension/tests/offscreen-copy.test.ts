import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { bundle } from './bundle.ts'

type CopyMessage = { target: 'offscreen'; type: 'copy-to-clipboard'; text: string }
type CopyResult = { ok: boolean; error?: string }
type MessageListener = (message: CopyMessage, sender: object, sendResponse: (result: CopyResult) => void) => void

async function createOffscreenContext() {
  let messageListener: MessageListener | undefined
  let textarea: { value: string } | undefined
  let copiedText: string | undefined

  const document = {
    body: {
      appendChild(element: { value: string }) {
        textarea = element
      },
    },
    createElement(tagName: string) {
      assert.equal(tagName, 'textarea')
      return {
        style: {},
        value: '',
        setAttribute() {},
        select() {},
        remove() {},
      }
    },
    execCommand(command: string) {
      assert.equal(command, 'copy')
      assert.ok(textarea)
      copiedText = textarea.value
      return true
    },
  }

  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener: MessageListener) {
          messageListener = listener
        },
      },
    },
  }

  const clipboardError = new Error('Document is not focused')
  clipboardError.name = 'NotAllowedError'
  const navigator = {
    clipboard: {
      writeText() {
        return Promise.reject(clipboardError)
      },
    },
  }

  runInNewContext(await bundle('offscreen', 'esm'), { chrome, document, navigator })

  return {
    copyMessage(message: CopyMessage) {
      return new Promise<CopyResult>((resolve) => {
        assert.ok(messageListener)
        messageListener(message, {}, resolve)
      })
    },
    copiedText: () => copiedText,
  }
}

test('offscreen copy succeeds when the document clipboard API is unfocused', async () => {
  const offscreen = await createOffscreenContext()
  const result = await offscreen.copyMessage({
    target: 'offscreen',
    type: 'copy-to-clipboard',
    text: 'src/views/project-management/projectPlan/index.vue',
  })

  assert.equal(result.ok, true)
  assert.equal(
    offscreen.copiedText(),
    'src/views/project-management/projectPlan/index.vue'
  )
})
