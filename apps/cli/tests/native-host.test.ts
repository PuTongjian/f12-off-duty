import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  encodeNativeMessage,
  PROTOCOL_VERSION,
  type HealthRequest,
} from '@fod/protocol'
import { getHostSocketPath } from '../src/host/native-host.ts'
import { requestHost } from '../src/host/socket-client.ts'
import { installHost } from '../src/install/chrome-host.ts'

test('fod native host relays health requests, reports versions and times out', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fod-native-home-'))
  const cliDirectory = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
  const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'
  const child = Bun.spawn([
    process.execPath,
    'run',
    'src/main.ts',
    extensionOrigin,
  ], {
    cwd: cliDirectory,
    env: { ...process.env, HOME: home, FOD_NATIVE_REQUEST_TIMEOUT_MS: '40' },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })

  try {
    const socketPath = getHostSocketPath(home)
    await waitForSocket(socketPath)
    const firstMessage = readNativeMessage(child.stdout)
    const healthRequest: HealthRequest = {
      version: PROTOCOL_VERSION,
      id: 'health-ok',
      type: 'health-check',
    }
    const healthPromise = requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: healthRequest.id, command: 'health' },
    })
    assert.deepEqual(await firstMessage, healthRequest)
    child.stdin.write(encodeNativeMessage({
      version: PROTOCOL_VERSION,
      id: healthRequest.id,
      type: 'health-result',
      host: true,
      extensionConnected: true,
      extensionVersion: '1.1.0',
    }))
    assert.deepEqual(await healthPromise, {
      version: PROTOCOL_VERSION,
      id: healthRequest.id,
      ok: true,
      host: true,
      extensionConnected: true,
      extensionVersion: '1.1.0',
    })

    const incompatible = await requestHost({
      home,
      request: { version: PROTOCOL_VERSION + 1, id: 'health-old', command: 'health' },
    })
    assert.equal(incompatible.ok, false)
    assert.equal(incompatible.error, 'protocol-version')

    const timedOutRequest = readNativeMessage(child.stdout)
    const timedOut = requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: 'health-timeout', command: 'health' },
    })
    assert.deepEqual(await timedOutRequest, {
      version: PROTOCOL_VERSION,
      id: 'health-timeout',
      type: 'health-check',
    })
    const timeoutResponse = await timedOut
    assert.equal(timeoutResponse.ok, false)
    assert.equal(timeoutResponse.error, 'timeout')

    const shutdown = await requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: 'shutdown', command: 'shutdown' },
    })
    assert.equal(shutdown.ok, true)
    assert.equal(shutdown.shutdown, true)
    await child.exited
    await assert.rejects(stat(socketPath), { code: 'ENOENT' })

    await installHost({
      home,
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      executablePath: '/Users/tester/fod',
    })
    const secondHost = Bun.spawn([
      process.execPath,
      'run',
      'src/main.ts',
      extensionOrigin,
    ], {
      cwd: cliDirectory,
      env: { ...process.env, HOME: home, FOD_NATIVE_REQUEST_TIMEOUT_MS: '40' },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    await waitForSocket(socketPath)
    const unsetup = Bun.spawnSync([process.execPath, 'run', 'src/main.ts', 'unsetup'], {
      cwd: cliDirectory,
      env: { ...process.env, HOME: home },
    })
    assert.equal(unsetup.exitCode, 0, unsetup.stderr.toString())
    await secondHost.exited
    await assert.rejects(stat(socketPath), { code: 'ENOENT' })
  } finally {
    child.kill()
    await child.exited
    await rm(home, { recursive: true, force: true })
  }
})

async function waitForSocket(path: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const socket = await stat(path)
      if (socket.isSocket()) return
    } catch {}
    await Bun.sleep(10)
  }
  throw new Error('Native host did not create its Unix socket.')
}

async function readNativeMessage(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  let buffer = Buffer.alloc(0)
  while (true) {
    const { value, done } = await reader.read()
    if (done) throw new Error('Native host closed stdout before writing a message.')
    buffer = Buffer.concat([buffer, Buffer.from(value)])
    if (buffer.length < 4) continue
    const length = buffer.readUInt32LE(0)
    if (buffer.length < length + 4) continue
    reader.releaseLock()
    return JSON.parse(buffer.toString('utf8', 4, length + 4))
  }
}
