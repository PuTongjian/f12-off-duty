import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  decodeNativeMessages,
  encodeNativeMessage,
  isHealthResponse,
  isSocketRequest,
  PROTOCOL_VERSION,
  type HostMessage,
  type SocketRequest,
  type SocketResponse,
} from '@fod/protocol'

const REQUEST_TIMEOUT_MS = Number(process.env.FOD_NATIVE_REQUEST_TIMEOUT_MS) || 1500
const SOCKET_REQUEST_LIMIT = 1024 * 1024

declare const FOD_VERSION: string

function hostVersion() {
  return typeof FOD_VERSION === 'string' ? FOD_VERSION : 'development'
}

type PendingRequest = {
  socket: Socket
  timer: ReturnType<typeof setTimeout>
  version: number
  command: Exclude<SocketRequest['command'], 'shutdown'>
}

type NativeHostOptions = {
  home: string
  extensionOrigin: string
  input: NodeJS.ReadStream
  output: NodeJS.WritableStream
}

export function getHostSocketPath(home: string) {
  return join(home, 'Library/Application Support/F12 Off Duty/host.sock')
}

export async function runNativeHost({
  home,
  extensionOrigin,
  input,
  output,
}: NativeHostOptions) {
  if (!/^chrome-extension:\/\/[a-p]{32}\/?$/.test(extensionOrigin)) {
    throw new Error('Chrome supplied an invalid extension origin.')
  }

  const socketPath = getHostSocketPath(home)
  await mkdir(join(home, 'Library/Application Support/F12 Off Duty'), {
    recursive: true,
    mode: 0o700,
  })
  await chmod(join(home, 'Library/Application Support/F12 Off Duty'), 0o700)
  await removeStaleSocket(socketPath)

  const pending = new Map<string, PendingRequest>()
  let portConnected = true
  let stopped = false
  let inputBuffer: Uint8Array = new Uint8Array()
  let server: Server

  function sendExtensionMessage(message: HostMessage) {
    const frame = encodeNativeMessage(message)
    output.write(frame)
  }

  function respond(socket: Socket, response: SocketResponse) {
    if (socket.destroyed) return
    socket.end(JSON.stringify(response) + '\n')
  }

  function expireRequest(id: string) {
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    respond(request.socket, {
      version: PROTOCOL_VERSION,
      id,
      ok: false,
      error: 'timeout',
      message: 'The extension did not answer before the request timed out.',
    })
  }

  function handleSocketRequest(socket: Socket, value: unknown) {
    if (!isSocketRequest(value)) {
      respond(socket, {
        version: PROTOCOL_VERSION,
        id: 'invalid',
        ok: false,
        error: 'host-not-ready',
        message: 'The request is invalid.',
      })
      return
    }
    if (value.version !== PROTOCOL_VERSION) {
      respond(socket, {
        version: PROTOCOL_VERSION,
        id: value.id,
        ok: false,
        error: 'protocol-version',
        message: `Expected protocol version ${PROTOCOL_VERSION}.`,
      })
      return
    }
    if (!portConnected && (value.command === 'requests-list' || value.command === 'requests-show')) {
      respond(socket, { version: PROTOCOL_VERSION, id: value.id, ok: false,
        error: 'extension-not-connected', message: 'The extension is not connected.' })
      return
    }

    if (value.command === 'shutdown') {
      respond(socket, {
        version: PROTOCOL_VERSION,
        id: value.id,
        ok: true,
        host: true,
        extensionConnected: true,
        shutdown: true,
      })
      setTimeout(stop, 0)
      return
    }

    if (!portConnected) {
      respond(socket, {
        version: PROTOCOL_VERSION,
        id: value.id,
        ok: true,
        host: true,
        extensionConnected: false,
        hostVersion: hostVersion(),
      })
      return
    }

    const timer = setTimeout(() => expireRequest(value.id), REQUEST_TIMEOUT_MS)
    pending.set(value.id, { socket, timer, version: value.version, command: value.command })
    socket.once('close', () => {
      const request = pending.get(value.id)
      if (!request) return
      clearTimeout(request.timer)
      pending.delete(value.id)
    })
    try {
      if (value.command === 'health') {
        sendExtensionMessage({ version: value.version, id: value.id, type: 'health-check' })
      } else if (value.command === 'requests-list') {
        sendExtensionMessage({
          version: value.version,
          id: value.id,
          type: 'requests-list',
          pageUrl: value.pageUrl,
          url: value.url,
          order: value.order ?? 'desc',
        })
      } else {
        sendExtensionMessage({ version: value.version, id: value.id, type: 'requests-show', ref: value.ref })
      }
    } catch {
      clearTimeout(timer)
      pending.delete(value.id)
      respond(socket, value.command === 'health'
        ? { version: PROTOCOL_VERSION, id: value.id, ok: true, host: true, extensionConnected: false,
            hostVersion: hostVersion() }
        : { version: PROTOCOL_VERSION, id: value.id, ok: false,
            error: 'extension-not-connected', message: 'Could not send the request to the extension.' })
    }
  }

  server = createServer((socket) => {
    let buffer = ''
    socket.on('error', () => {})
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > SOCKET_REQUEST_LIMIT) {
        socket.destroy(new RangeError('Socket request exceeds 1 MiB.'))
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      const line = buffer.slice(0, newline)
      buffer = ''
      try {
        handleSocketRequest(socket, JSON.parse(line))
      } catch {
        socket.destroy(new Error('Invalid socket request JSON.'))
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  await chmod(socketPath, 0o600)

  function onInputData(chunk: Buffer) {
    inputBuffer = Buffer.concat([Buffer.from(inputBuffer), Buffer.from(chunk)])
    try {
      const decoded = decodeNativeMessages(inputBuffer)
      inputBuffer = decoded.remainder
      for (const value of decoded.messages) handleExtensionMessage(value)
    } catch {
      stop()
    }
  }

  function handleExtensionMessage(value: unknown) {
    if (!value || typeof value !== 'object' || typeof (value as { id?: unknown }).id !== 'string') return
    const responseMessage = value as Record<string, unknown>
    const id = responseMessage.id as string
    const request = pending.get(id)
    if (!request) return
    const expectedType = request.command === 'health' ? 'health-result' : `${request.command}-result`
    if (responseMessage.type !== expectedType) return
    clearTimeout(request.timer)
    pending.delete(id)
    if (!Number.isSafeInteger(responseMessage.version) || responseMessage.version !== request.version) {
      respond(request.socket, {
        version: PROTOCOL_VERSION,
        id,
        ok: false,
        error: 'protocol-version',
        message: `Extension replied with protocol version ${responseMessage.version}.`,
      })
      return
    }
    if (request.command !== 'health') {
      respond(request.socket, value as SocketResponse)
      return
    }
    if (!isHealthResponse(value)) return
    const response: SocketResponse = {
      version: PROTOCOL_VERSION,
      id,
      ok: true,
      host: true,
      extensionConnected: value.extensionConnected,
      extensionVersion: value.extensionVersion,
      hostVersion: hostVersion(),
    }
    respond(request.socket, response)
  }

  input.on('data', onInputData)
  input.once('end', stop)
  input.once('close', stop)

  function stop() {
    if (stopped) return
    stopped = true
    portConnected = false
    for (const [id, request] of pending) {
      clearTimeout(request.timer)
      respond(request.socket, request.command === 'health'
        ? { version: PROTOCOL_VERSION, id, ok: true, host: true, extensionConnected: false,
            hostVersion: hostVersion() }
        : { version: PROTOCOL_VERSION, id, ok: false,
            error: 'extension-not-connected', message: 'The extension disconnected before answering the request.' })
    }
    pending.clear()
    input.removeListener('data', onInputData)
    input.destroy?.()
    server.close(() => {
      void rm(socketPath, { force: true })
    })
  }

  return { socketPath, stop }
}

async function removeStaleSocket(socketPath: string) {
  let socketInfo
  try {
    socketInfo = await lstat(socketPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
  if (!socketInfo.isSocket()) throw new Error('The native host socket path is not a socket.')

  await new Promise<void>((resolve, reject) => {
    const probe = createConnection(socketPath)
    probe.once('connect', () => {
      probe.destroy()
      reject(new Error('The F12 Off Duty native host is already running.'))
    })
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve()
      else reject(error)
    })
  })
  await rm(socketPath)
}
