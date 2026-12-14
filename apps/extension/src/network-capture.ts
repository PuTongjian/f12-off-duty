import type { CapturedBody, DocumentNetworkRecords, NetworkRules, RequestEntry, ReadSnapshot } from './network-types.ts'

(() => {
  const snapshotKey = Symbol.for('copy-source-path-extension.network')
  const page = globalThis as typeof globalThis & Record<symbol, unknown>
  if (page[snapshotKey]) return

  const ENTRY_LIMIT = 50
  const BODY_LIMIT = 128 * 1024
  const URL_LIMIT = 4096
  const entries = new Map<number, RequestEntry>()
  const encoder = new TextEncoder()
  const clone = globalThis.structuredClone
  let nextId = 0
  let revision = 0
  let rules: NetworkRules = { include: [], ignore: [] }

  const records: DocumentNetworkRecords = {
    list({ pageUrl, urlContains = '', order, knownRevision }) {
      if (knownRevision === revision) return { revision }
      const needle = urlContains.toLowerCase()
      const rows = Array.from(entries.values())
        .filter((entry) => (pageUrl === undefined || entry.pageUrl === pageUrl) && entry.url.toLowerCase().includes(needle))
        .sort((left, right) => {
          const timeDifference = left.startedAt - right.startedAt
          return timeDifference === 0 ? left.id - right.id : (order === 'asc' ? timeDifference : -timeDifference)
        })
        .map(({ id, kind, method, url, pageUrl, startedAt, status }) => ({
          id, kind, method, url, pageUrl, startedAt, status,
        }))
      return { revision, rows }
    },
    remove(id) {
      if (!entries.delete(id)) return false
      revision++
      return true
    },
    clear() {
      if (entries.size === 0) return false
      entries.clear()
      revision++
      return true
    },
  }
  Object.defineProperty(globalThis, Symbol.for('copy-source-path-extension.network-records'), { value: records })

  const snapshot: ReadSnapshot = (knownRevision) => {
    return records.list({ order: 'desc', knownRevision: knownRevision ?? undefined })
  }
  Object.defineProperty(globalThis, snapshotKey, { value: snapshot })
  Object.defineProperty(globalThis, Symbol.for('copy-source-path-extension.network-get'), {
    value: (id: number) => clone(entries.get(id) ?? null),
  })

  function matches(rule: string, url: URL) {
    const value = rule.startsWith('/') ? url.pathname : url.href
    return rule.endsWith('*') ? value.startsWith(rule.slice(0, -1)) : value === rule
  }

  function shouldCapture(url: URL) {
    return !rules.ignore.some((rule) => matches(rule, url)) &&
      (rules.include.length === 0 || rules.include.some((rule) => matches(rule, url)))
  }

  Object.defineProperty(globalThis, Symbol.for('copy-source-path-extension.network-rules'), {
    value(settings: Partial<NetworkRules> | null) {
      const isRuleList = (list: unknown): list is string[] => Array.isArray(list) && list.every((rule) => typeof rule === 'string')
      if (!isRuleList(settings?.include) || !isRuleList(settings?.ignore)) return false
      rules = { include: settings.include, ignore: settings.ignore }
      for (const entry of entries.values()) {
        try {
          if (shouldCapture(new URL(entry.url))) continue
          records.remove(entry.id)
        } catch {
          // A truncated URL may no longer be parseable.
        }
      }
      return true
    },
  })

  function start(kind: RequestEntry['kind'], method: string, url: URL, headers: Record<string, string> = {}) {
    if (!shouldCapture(url)) return
    const id = ++nextId
    entries.set(id, {
      id,
      kind,
      method,
      url: url.href.slice(0, URL_LIMIT),
      pageUrl: location.href,
      startedAt: Date.now(),
      status: null,
      headers,
      request: 'pending',
      response: 'pending',
    })
    if (entries.size > ENTRY_LIMIT) {
      const oldest = entries.keys().next()
      if (!oldest.done) entries.delete(oldest.value)
    }
    revision++
    return id
  }

  function update(id: number, patch: Partial<RequestEntry>) {
    const entry = entries.get(id)
    if (!entry) return
    Object.assign(entry, patch)
    revision++
  }

  function textBody(text: string) {
    const bytes = encoder.encode(text.slice(0, BODY_LIMIT + 1))
    if (bytes.length <= BODY_LIMIT) return { text, truncated: false }
    return {
      text: new TextDecoder().decode(bytes.subarray(0, BODY_LIMIT), { stream: true }),
      truncated: true,
    }
  }

  function isText(type: string | null) {
    const mime = type?.split(';', 1)[0].trim().toLowerCase()
    return !mime || (mime.startsWith('text/') && mime !== 'text/event-stream') ||
      /^application\/(?:[\w.-]+\+)?(?:json|xml)$/.test(mime) ||
      mime === 'application/x-www-form-urlencoded' || mime === 'application/javascript'
  }

  async function readStream(stream: ReadableStream<Uint8Array> | null, id: number): Promise<CapturedBody> {
    if (!stream) return 'unavailable'
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let size = 0
    let text = ''
    let finished = false

    try {
      while (entries.has(id)) {
        const { done, value } = await reader.read()
        if (done) {
          finished = true
          return { text: text + decoder.decode(), truncated: false }
        }
        const remaining = BODY_LIMIT - size
        text += decoder.decode(value.subarray(0, remaining), { stream: true })
        if (value.byteLength > remaining) return { text, truncated: true }
        size += value.byteLength
      }
      return 'unavailable'
    } finally {
      // A cloned stream can wait for the page's branch to finish canceling.
      if (!finished) void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  function recordBody(id: number, field: 'request' | 'response', read: () => CapturedBody | Promise<CapturedBody>) {
    try {
      const body = read()
      if (body instanceof Promise) {
        void body.then(
          (value) => update(id, { [field]: value }),
          () => update(id, { [field]: 'unavailable' }),
        )
      } else {
        update(id, { [field]: body })
      }
    } catch {
      update(id, { [field]: 'unavailable' })
    }
  }

  function readRequestValue(body: unknown, id: number): CapturedBody | Promise<CapturedBody> {
    if (body == null) return 'none'
    if (typeof body === 'string') return textBody(body)
    if (body instanceof URLSearchParams) return textBody(body.toString())
    if (body instanceof FormData) {
      // Arrays preserve duplicate fields and the order used by the request.
      return textBody(JSON.stringify(Array.from(body, ([key, value]) => [
        key, typeof value === 'string' ? value : { file: value.name, size: value.size },
      ])))
    }
    if (body instanceof Blob && body.type && isText(body.type)) return readStream(body.stream(), id)
    if (body instanceof Document) return textBody(new XMLSerializer().serializeToString(body))
    return 'unsupported'
  }

  function readFetchRequest(request: Request | null, init: RequestInit | undefined, method: string, id: number) {
    if (method === 'GET' || method === 'HEAD') return 'none'
    if (init?.body != null) return readRequestValue(init.body, id)
    if (!request?.body) return 'none'
    const type = new Headers(init?.headers ?? request.headers).get('content-type')
    return isText(type) ? readStream(request.clone().body, id) : 'unsupported'
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = function fetch(this: typeof globalThis, input: RequestInfo | URL, init?: RequestInit) {
    let id: number | undefined
    try {
      const isRequest = input instanceof Request
      const request = isRequest ? input : null
      const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase()
      const url = new URL(isRequest ? input.url : input, document.baseURI)
      const headers = Object.fromEntries(new Headers(init?.headers ?? request?.headers).entries())
      id = start('fetch', method, url, headers)
      const requestId = id
      if (requestId !== undefined) recordBody(requestId, 'request', () => readFetchRequest(request, init, method, requestId))
    } catch {
      // Leave native fetch responsible for processing invalid arguments.
    }

    const result: Promise<Response> = Reflect.apply(originalFetch, this, arguments)
    if (id === undefined) return result
    void result.then(
      (response) => {
        if (!entries.has(id)) return
        update(id, { status: response.status })
        recordBody(id, 'response', () => {
          if (response.type === 'opaque' || response.type === 'opaqueredirect') return 'unavailable'
          if (!response.body) return 'none'
          if (!isText(response.headers.get('content-type'))) return 'unsupported'
          return readStream(response.clone().body, id)
        })
      },
      () => update(id, { status: 0, response: 'unavailable' }),
    ).catch(() => {})
    return result
  }

  const xhrRequests = new WeakMap<XMLHttpRequest, {
    method: string
    url: URL
    headers: Array<[string, string]>
    cancel?: (() => void) | null
  }>()
  const xhr = XMLHttpRequest.prototype
  const originalOpen = xhr.open
  const originalSend = xhr.send
  const originalSetRequestHeader = xhr.setRequestHeader

  xhr.open = function open(this: XMLHttpRequest, method: string, url: string | URL) {
    Reflect.apply(originalOpen, this, arguments)
    xhrRequests.get(this)?.cancel?.()
    try {
      xhrRequests.set(this, {
        method: String(method).toUpperCase(),
        url: new URL(url, document.baseURI),
        headers: [],
      })
    } catch {
      xhrRequests.delete(this)
    }
  }

  xhr.setRequestHeader = function setRequestHeader(this: XMLHttpRequest, name: string, value: string) {
    const result = Reflect.apply(originalSetRequestHeader, this, arguments)
    const request = xhrRequests.get(this)
    if (request) request.headers.push([String(name).toLowerCase(), String(value)])
    return result
  }

  xhr.send = function send(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const request = xhrRequests.get(this)
    if (!request || request.cancel || this.readyState !== XMLHttpRequest.OPENED) {
      return Reflect.apply(originalSend, this, arguments)
    }

    const { method, url } = request
    const headers: Record<string, string> = {}
    for (const [name, value] of request.headers) {
      headers[name] = headers[name] ? `${headers[name]}, ${value}` : value
    }
    const id = start('xhr', method, url, headers)
    if (id === undefined) return Reflect.apply(originalSend, this, arguments)
    recordBody(id, 'request', () => (
      method === 'GET' || method === 'HEAD' ? 'none' : readRequestValue(body, id)
    ))

    const detach = () => {
      this.removeEventListener('loadend', finish)
      request.cancel = null
    }
    const finish = () => {
      detach()
      if (!entries.has(id)) return
      update(id, { status: this.status })
      recordBody(id, 'response', () => {
        if (this.status === 0) return 'unavailable'
        if (method === 'HEAD' || this.status === 204 || this.status === 205) return 'none'
        const type = this.getResponseHeader('content-type')
        if (!isText(type)) return 'unsupported'
        if (!this.responseType || this.responseType === 'text') return textBody(this.responseText)
        if (this.responseType === 'json') return textBody(JSON.stringify(this.response))
        if (this.responseType === 'blob' && this.response) return readStream(this.response.stream(), id)
        if (this.responseType === 'arraybuffer' && this.response) {
          const truncated = this.response.byteLength > BODY_LIMIT
          const bytes = new Uint8Array(this.response, 0, Math.min(BODY_LIMIT, this.response.byteLength))
          return { text: new TextDecoder().decode(bytes, { stream: truncated }), truncated }
        }
        if (this.responseType === 'document' && this.response) {
          return textBody(new XMLSerializer().serializeToString(this.response))
        }
        return 'unsupported'
      })
    }
    request.cancel = () => {
      detach()
      update(id, { status: 0, response: 'unavailable' })
    }

    this.addEventListener('loadend', finish, { once: true })
    try {
      return Reflect.apply(originalSend, this, arguments)
    } catch (error) {
      request.cancel?.()
      throw error
    }
  }
})()
