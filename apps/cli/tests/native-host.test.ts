import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createServer } from 'node:net'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  encodeNativeMessage,
  PROTOCOL_VERSION,
  type HealthRequest,
} from '@fod/protocol'
import { getHostSocketPath, runNativeHost } from '../src/host/native-host.ts'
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
    assert.equal('shutdown' in shutdown && shutdown.shutdown, true)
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

test('fod requests list returns JSON summaries and explicit connection errors', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fod-list-home-'))
  const cliDirectory = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'
  const child = Bun.spawn([process.execPath, 'run', 'src/main.ts', origin], {
    cwd: cliDirectory,
    env: { ...process.env, HOME: home, FOD_NATIVE_REQUEST_TIMEOUT_MS: '80' },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  })
  try {
    await waitForSocket(getHostSocketPath(home))
    const responsePromise = captureProcess([process.execPath, 'run', 'src/main.ts', 'requests', 'list', '--json', '--url', '/api', '--order', 'asc'], cliDirectory, home)
    const nativeRequest = await readNativeMessage(child.stdout)
    assert.deepEqual(nativeRequest, {
      version: PROTOCOL_VERSION, id: nativeRequest.id, type: 'requests-list', url: '/api', order: 'asc',
    })
    const summary = { id: 2, kind: 'fetch', method: 'GET', url: 'http://localhost/api', status: 200,
      pageUrl: 'http://localhost/app?tab=one#top', startedAt: 10, detailRef: 'doc:2' }
    child.stdin.write(encodeNativeMessage({ version: PROTOCOL_VERSION, id: nativeRequest.id,
      type: 'requests-list-result', ok: true, pageUrl: summary.pageUrl, match: 'exact', requests: [summary] }))
    const result = await responsePromise
    assert.equal(result.exitCode, 0)
    assert.deepEqual(JSON.parse(result.stdout), { pageUrl: summary.pageUrl, match: 'exact', requests: [summary] })
  } finally {
    child.kill()
    await child.exited
    await rm(home, { recursive: true, force: true })
  }
})

test('fod requests list process reports protocol, page and connection errors as JSON', async () => {
  const cliDirectory = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
  for (const error of ['extension-not-connected', 'no-queryable-page', 'protocol-version', 'timeout']) {
    const home = await mkdtemp(join(tmpdir(), 'fod-list-error-'))
    const socketPath = getHostSocketPath(home)
    await mkdir(dirname(socketPath), { recursive: true })
    const server = createServer((socket) => {
      let buffer = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk) => {
        buffer += chunk
        if (!buffer.includes('\n')) return
        const request = JSON.parse(buffer) as { id: string }
        socket.end(JSON.stringify({ version: PROTOCOL_VERSION, id: request.id, ok: false, error, message: `test ${error}` }) + '\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(socketPath, resolve))
    try {
      const result = await captureProcess([process.execPath, 'run', 'src/main.ts', 'requests', 'list', '--json'], cliDirectory, home)
      assert.equal(result.exitCode, 1)
      assert.deepEqual(JSON.parse(result.stdout), { error, message: `test ${error}` })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(home, { recursive: true, force: true })
    }
  }
})

test('native host keeps health status and reports list delivery failures explicitly', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fod-native-write-error-'))
  const input = new PassThrough() as unknown as NodeJS.ReadStream
  const output = { write() { throw new Error('native output is closed') } } as unknown as NodeJS.WritableStream
  const host = await runNativeHost({
    home,
    extensionOrigin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/',
    input,
    output,
  })

  try {
    const listResponse = await requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: 'list-write-error', command: 'requests-list' },
    })
    assert.equal(listResponse.ok, false)
    assert.equal(listResponse.error, 'extension-not-connected')

    const healthResponse = await requestHost({
      home,
      request: { version: PROTOCOL_VERSION, id: 'health-write-error', command: 'health' },
    })
    assert.equal(healthResponse.ok, true)
    assert.equal('host' in healthResponse && healthResponse.host, true)
    assert.equal('extensionConnected' in healthResponse && healthResponse.extensionConnected, false)
  } finally {
    host.stop()
    input.destroy()
    await rm(home, { recursive: true, force: true })
  }
})

async function captureProcess(command: string[], cwd: string, home: string) {
  const child = Bun.spawn(command, { cwd, env: { ...process.env, HOME: home }, stdout: 'pipe', stderr: 'pipe' })
  const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
  return { exitCode, stdout }
}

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
