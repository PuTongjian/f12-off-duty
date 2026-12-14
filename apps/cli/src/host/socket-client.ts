import { createConnection } from 'node:net'
import {
  MAX_NATIVE_REQUEST_BYTES,
  PROTOCOL_VERSION,
  type SocketRequest,
  type SocketResponse,
} from '@fod/protocol'
import { getHostSocketPath } from './native-host.ts'

type RequestHostOptions = {
  home: string
  request: SocketRequest
  timeoutMs?: number
}

export async function requestHost({
  home,
  request,
  timeoutMs = 2000,
}: RequestHostOptions): Promise<SocketResponse> {
  const socket = createConnection(getHostSocketPath(home))
  // Chrome can send more than 1 MiB to the host. JSON escaping can push a record with
  // two captured bodies over that size even though each body is limited to 128 KiB.
  const responseLimit = request.command === 'requests-show' ? MAX_NATIVE_REQUEST_BYTES + 1 : 1024 * 1024
  const response = await new Promise<unknown>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('Native host socket request timed out.'))
    }, timeoutMs)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'))
    socket.on('data', (chunk: string) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > responseLimit) {
        clearTimeout(timer)
        socket.destroy()
        reject(new Error('Native host socket response exceeds the allowed size.'))
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      clearTimeout(timer)
      socket.end()
      try {
        resolve(JSON.parse(buffer.slice(0, newline)))
      } catch {
        reject(new Error('Native host returned invalid JSON.'))
      }
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })

  if (!response || typeof response !== 'object') {
    throw new Error('Native host returned an invalid response.')
  }
  const result = response as Partial<SocketResponse>
  if (result.id !== request.id) throw new Error('Native host response ID did not match.')
  if (result.version !== PROTOCOL_VERSION) {
    throw new Error(`Native host protocol version ${result.version} is incompatible.`)
  }
  return response as SocketResponse
}
