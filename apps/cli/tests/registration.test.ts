import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { installHost, uninstallHost } from '../src/install/chrome-host.ts'

test('setup writes an idempotent user-level Chrome host registration', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fod-home-'))
  const executablePath = '/Users/tester/fod'

  try {
    const first = await installHost({
      home,
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      executablePath,
    })
    const second = await installHost({
      home,
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      executablePath,
    })
    const registration = JSON.parse(await readFile(first.path, 'utf8'))
    const directory = await stat(first.directory)
    const file = await stat(first.path)

    assert.equal(second.path, first.path)
    assert.equal(registration.name, 'com.f12offduty.host')
    assert.equal(registration.path, executablePath)
    assert.deepEqual(registration.allowed_origins, [
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
    ])
    assert.equal(directory.mode & 0o777, 0o700)
    assert.equal(file.mode & 0o777, 0o600)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('setup rejects an invalid extension ID and unsetup removes only its own registration', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fod-home-'))
  try {
    await assert.rejects(
      installHost({ home, extensionId: 'invalid-id', executablePath: '/Users/tester/fod' }),
      /extension ID/,
    )
    const installed = await installHost({
      home,
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      executablePath: '/Users/tester/fod',
    })
    assert.equal(await uninstallHost({ home }), true)
    assert.equal(await uninstallHost({ home }), false)
    await assert.rejects(readFile(installed.path), { code: 'ENOENT' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
