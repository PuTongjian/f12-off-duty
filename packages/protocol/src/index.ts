export const PROTOCOL_VERSION = 1
export const MAX_NATIVE_HOST_MESSAGE_BYTES = 1024 * 1024
export const MAX_NATIVE_REQUEST_BYTES = 64 * 1024 * 1024

export type VersionedMessage<Type extends string> = {
  version: number
  id: string
  type: Type
}

export type RequestBody =
  | { status: 'pending' | 'none' | 'unavailable' | 'unsupported' }
  | { status: 'available' | 'truncated'; text: string }

export type RequestSummary = {
  id: number
  kind: 'fetch' | 'xhr'
  method: string
  url: string
  status: number | null
  pageUrl: string
  startedAt: number
  detailRef: string
}

export type RequestDetails = RequestSummary & {
  headers: { status: 'available' | 'none'; values: Record<string, string> }
  request: RequestBody
  response: RequestBody
}

export type RequestErrorCode =
  | 'extension-not-connected'
  | 'no-queryable-page'
  | 'stale-reference'
  | 'protocol-version'
  | 'timeout'
  | 'invalid-request'
  | 'host-not-ready'

export type HealthRequest = VersionedMessage<'health-check'>
export type RequestMatch = 'exact' | 'page-url'
export type RequestsListRequest = VersionedMessage<'requests-list'> & {
  pageUrl?: string
  url?: string
  order: 'asc' | 'desc'
}
export type RequestsShowRequest = VersionedMessage<'requests-show'> & { ref: string }

export type HealthResponse = VersionedMessage<'health-result'> & {
  host: true
  extensionConnected: boolean
  hostVersion?: string
  extensionVersion?: string
}

export type HostMessage = HealthRequest | RequestsListRequest | RequestsShowRequest
type RequestsListSuccess = VersionedMessage<'requests-list-result'> & {
  ok: true
  pageUrl: string
  match: RequestMatch
  requests: RequestSummary[]
}
type RequestsShowSuccess = VersionedMessage<'requests-show-result'> & {
  ok: true
  pageUrl: string
  match: RequestMatch
  request: RequestDetails
}
type RequestFailure = {
  ok: false
  error: RequestErrorCode
  message: string
}
export type ExtensionMessage = HealthResponse | RequestsListSuccess | RequestsShowSuccess |
  (VersionedMessage<'requests-list-result' | 'requests-show-result'> & RequestFailure)

export type SocketQuery =
  | { command: 'requests-list'; pageUrl?: string; url?: string; order?: 'asc' | 'desc' }
  | { command: 'requests-show'; ref: string }

export type SocketRequest = {
  version: number
  id: string
} & (
  | { command: 'health' }
  | { command: 'shutdown' }
  | SocketQuery
)

export type SocketResponse =
  | {
      version: number
      id: string
      ok: true
      host: true
      extensionConnected: boolean
      hostVersion?: string
      extensionVersion?: string
      shutdown?: true
    }
  | RequestsListSuccess
  | RequestsShowSuccess
  | ({ version: number; id: string } & RequestFailure)

export function encodeNativeMessage(message: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message))
  if (body.length > MAX_NATIVE_HOST_MESSAGE_BYTES) {
    throw new RangeError('Native Messaging response exceeds 1 MiB.')
  }
  const frame = new Uint8Array(body.length + 4)
  new DataView(frame.buffer).setUint32(0, body.length, true)
  frame.set(body, 4)
  return frame
}

export function decodeNativeMessages(buffer: Uint8Array): {
  messages: unknown[]
  remainder: Uint8Array
} {
  const messages: unknown[] = []
  let offset = 0
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)

  while (buffer.length - offset >= 4) {
    const length = view.getUint32(offset, true)
    if (length > MAX_NATIVE_REQUEST_BYTES) {
      throw new RangeError('Native Messaging request exceeds 64 MiB.')
    }
    if (buffer.length - offset - 4 < length) break
    messages.push(JSON.parse(new TextDecoder().decode(buffer.subarray(offset + 4, offset + 4 + length))))
    offset += 4 + length
  }

  return { messages, remainder: buffer.subarray(offset) }
}

export function isSocketRequest(value: unknown): value is SocketRequest {
  if (!value || typeof value !== 'object') return false
  const request = value as Partial<SocketRequest>
  return typeof request.id === 'string' &&
    (request.command === 'health' || request.command === 'shutdown' || request.command === 'requests-list' ||
      (request.command === 'requests-show' && typeof request.ref === 'string')) &&
    Number.isSafeInteger(request.version)
}

export function isHealthRequest(value: unknown): value is HealthRequest {
  if (!value || typeof value !== 'object') return false
  const request = value as Partial<HealthRequest>
  return typeof request.id === 'string' &&
    request.type === 'health-check' &&
    Number.isSafeInteger(request.version)
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  if (!value || typeof value !== 'object') return false
  const response = value as Partial<HealthResponse>
  return typeof response.id === 'string' &&
    response.type === 'health-result' &&
    response.host === true &&
    typeof response.extensionConnected === 'boolean' &&
    Number.isSafeInteger(response.version)
}
