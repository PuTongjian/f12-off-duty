(() => {
  const snapshotKey = Symbol.for('copy-source-path-extension.network')
  if (globalThis[snapshotKey]) return

  const ENTRY_LIMIT = 50
  const BODY_LIMIT = 128 * 1024
  const URL_LIMIT = 4096
  const entries = new Map()
  const encoder = new TextEncoder()
  const clone = globalThis.structuredClone
  let nextId = 0
  let revision = 0
  let rules = { include: [], ignore: [] }

  Object.defineProperty(globalThis, snapshotKey, {
    value(selectedId, knownRevision) {
      if (knownRevision === revision) return { revision }
      const rows = Array.from(entries.values()).reverse()
      const selected = entries.get(selectedId) ?? rows[0] ?? null
      return {
        revision,
        rows: rows.map(({ id, kind, method, url, status }) => ({ id, kind, method, url, status })),
        selected: clone(selected),
      }
    },
  })

  function matches(rule, url) {
    const value = rule.startsWith('/') ? url.pathname : url.href
    return rule.endsWith('*') ? value.startsWith(rule.slice(0, -1)) : value === rule
  }

  function shouldCapture(url) {
    return !rules.ignore.some((rule) => matches(rule, url)) &&
      (rules.include.length === 0 || rules.include.some((rule) => matches(rule, url)))
  }

  Object.defineProperty(globalThis, Symbol.for('copy-source-path-extension.network-rules'), {
    value(settings) {
      const isRuleList = (list) => Array.isArray(list) && list.every((rule) => typeof rule === 'string')
      if (!isRuleList(settings?.include) || !isRuleList(settings?.ignore)) return false
      rules = settings
      for (const [id, entry] of entries) {
        try {
          if (shouldCapture(new URL(entry.url))) continue
          entries.delete(id)
          revision++
        } catch {
          // A truncated URL may no longer be parseable.
        }
      }
      return true
    },
  })

  function start(kind, method, url) {
    if (!shouldCapture(url)) return
    const id = ++nextId
    entries.set(id, {
      id, kind, method, url: url.href.slice(0, URL_LIMIT), status: null,
      request: 'pending',
      response: 'pending',
    })
    if (entries.size > ENTRY_LIMIT) entries.delete(entries.keys().next().value)
    revision++
    return id
  }

  function update(id, patch) {
    const entry = entries.get(id)
    if (!entry) return
    Object.assign(entry, patch)
    revision++
  }

  function textBody(text) {
    const bytes = encoder.encode(text.slice(0, BODY_LIMIT + 1))
    if (bytes.length <= BODY_LIMIT) return { text, truncated: false }
    return {
      text: new TextDecoder().decode(bytes.subarray(0, BODY_LIMIT), { stream: true }),
      truncated: true,
    }
  }

  function isText(type) {
    const mime = type?.split(';', 1)[0].trim().toLowerCase()
    return !mime || (mime.startsWith('text/') && mime !== 'text/event-stream') ||
      /^application\/(?:[\w.-]+\+)?(?:json|xml)$/.test(mime) ||
      mime === 'application/x-www-form-urlencoded' || mime === 'application/javascript'
  }

  async function readStream(stream, id) {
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

  function recordBody(id, field, read) {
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

  function readRequestValue(body, id) {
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

  function readFetchRequest(request, init, method, id) {
    if (method === 'GET' || method === 'HEAD') return 'none'
    if (init?.body != null) return readRequestValue(init.body, id)
    if (!request?.body) return 'none'
    const type = new Headers(init?.headers ?? request.headers).get('content-type')
    return isText(type) ? readStream(request.clone().body, id) : 'unsupported'
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = function fetch(input, init) {
    let id
    try {
      const request = input instanceof Request ? input : null
      const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase()
      const url = new URL(request?.url ?? input, document.baseURI)
      id = start('fetch', method, url)
      if (id !== undefined) recordBody(id, 'request', () => readFetchRequest(request, init, method, id))
    } catch {
      // Leave native fetch responsible for processing invalid arguments.
    }

    const result = originalFetch.apply(this, arguments)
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

  const xhrRequests = new WeakMap()
  const xhr = XMLHttpRequest.prototype
  const originalOpen = xhr.open
  const originalSend = xhr.send

  xhr.open = function open(method, url) {
    originalOpen.apply(this, arguments)
    xhrRequests.get(this)?.cancel?.()
    try {
      xhrRequests.set(this, {
        method: String(method).toUpperCase(),
        url: new URL(url, document.baseURI),
      })
    } catch {
      xhrRequests.delete(this)
    }
  }

  xhr.send = function send(body) {
    const request = xhrRequests.get(this)
    if (!request || request.cancel || this.readyState !== XMLHttpRequest.OPENED) {
      return originalSend.apply(this, arguments)
    }

    const { method, url } = request
    const id = start('xhr', method, url)
    if (id === undefined) return originalSend.apply(this, arguments)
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
      return originalSend.apply(this, arguments)
    } catch (error) {
      request.cancel?.()
      throw error
    }
  }
})()
