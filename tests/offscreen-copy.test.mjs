import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const offscreenSource = await readFile(new URL('../offscreen.js', import.meta.url), 'utf8')

function createOffscreenContext() {
  let messageListener
  let textarea
  let copiedText

  const document = {
    body: {
      appendChild(element) {
        textarea = element
      },
    },
    createElement(tagName) {
      assert.equal(tagName, 'textarea')
      return {
        style: {},
        value: '',
        setAttribute() {},
        select() {},
        remove() {},
      }
    },
    execCommand(command) {
      assert.equal(command, 'copy')
      copiedText = textarea.value
      return true
    },
  }

  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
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

  runInNewContext(offscreenSource, { chrome, document, navigator })

  return {
    copyMessage(message) {
      return new Promise((resolve) => {
        messageListener(message, {}, resolve)
      })
    },
    copiedText: () => copiedText,
  }
}

test('offscreen copy succeeds when the document clipboard API is unfocused', async () => {
  const offscreen = createOffscreenContext()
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
