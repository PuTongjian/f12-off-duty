import { networkPanelStyles } from './network-panel-style.ts'
import type { CapturedBody, NetworkSnapshot, RequestEntry, RequestRow } from './network-types.ts'

(() => {
  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'closed' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(networkPanelStyles)
  shadow.adoptedStyleSheets = [sheet]

  function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className?: string, text?: string) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(className: string, label?: string) {
    const node = element('button', className, label)
    node.type = 'button'
    return node
  }

  const launcher = button('launcher', '网络')
  launcher.setAttribute('aria-label', '网络请求')
  launcher.setAttribute('aria-expanded', 'false')
  launcher.setAttribute('aria-controls', 'request-panel')

  const panel = element('section', 'panel')
  panel.id = 'request-panel'
  panel.hidden = true
  panel.setAttribute('aria-labelledby', 'request-title')

  const heading = element('header', 'heading')
  const title = element('h2', '', '网络请求')
  title.id = 'request-title'
  const count = element('span', 'count')
  const rules = button('', '规则设置')
  const close = button('close', '关闭')
  heading.append(title, count, rules, close)

  const message = element('p', 'message')
  message.setAttribute('role', 'status')
  const workspace = element('div', 'workspace')
  const list = element('div', 'requests')
  list.setAttribute('aria-label', '最近请求')
  const detail = element('div', 'detail')
  workspace.append(list, detail)
  panel.append(heading, message, workspace)
  const overlay = element('div')
  overlay.dataset.theme = 'network'
  overlay.append(panel, launcher)
  shadow.append(overlay)
  document.documentElement.append(host)

  const detailBar = element('div', 'detail-bar')
  const requestTitle = element('h3')
  const copyBoth = button('', '复制两者')
  const url = element('p', 'detail-url')
  const feedback = element('span', 'feedback')
  feedback.setAttribute('role', 'status')
  detailBar.append(requestTitle, copyBoth, feedback)

  function payloadSection(title: string) {
    const section = element('section', 'payload')
    const header = element('div', 'payload-heading')
    const copy = button('')
    const notice = element('p', 'truncated', '正文超过 128 KiB，已截断')
    const body = element('pre', 'body')
    body.tabIndex = 0
    body.setAttribute('aria-label', title)
    header.append(element('h3', '', title), copy)
    section.append(header, notice, body)
    return { section, copy, notice, body }
  }

  const requestBody = payloadSection('请求体')
  const responseBody = payloadSection('响应体')
  detail.append(detailBar, url, requestBody.section, responseBody.section)

  const bodyMessages = {
    pending: '正在读取…',
    none: '无正文',
    unavailable: '正文不可用',
    unsupported: '此正文类型仅记录请求信息',
  }

  let selectedId: number | null = null
  let revision: number | null = null
  let selectedSignature = ''
  let listSignature = ''
  let pendingRead = false
  let readTimer: number | undefined
  let generation = 0

  function setMessage(text: string) {
    message.hidden = !text
    message.textContent = text
    workspace.hidden = Boolean(text)
  }

  function jsonOrText(body: CapturedBody): unknown {
    if (typeof body !== 'object' || body.truncated) return null
    try {
      return JSON.parse(body.text)
    } catch {
      return body.text
    }
  }

  function renderBody(section: ReturnType<typeof payloadSection>, body: CapturedBody, label: string, value: string | undefined) {
    const available = typeof body === 'object'
    section.body.classList.toggle('muted', !available)
    section.body.textContent = available ? body.text || '（空）' : bodyMessages[body] ?? '正文不可用'
    section.copy.textContent = label
    section.copy.disabled = value === undefined
    section.copy.onclick = value === undefined ? null : () => copy(value)
    section.notice.hidden = !available || !body.truncated
  }

  function renderSelection(row: RequestEntry) {
    const signature = JSON.stringify(row)
    if (signature === selectedSignature) return
    selectedSignature = signature
    detail.removeAttribute('aria-busy')
    requestTitle.textContent = row.method + (row.status ? ' / ' + row.status : '')
    url.textContent = row.url
    feedback.textContent = ''
    const { request, response } = row
    const decoded = jsonOrText(response)
    const hasData = decoded !== null && typeof decoded === 'object' && 'data' in decoded && Object.hasOwn(decoded, 'data')
    const data = hasData ? decoded.data : decoded
    const requestText = typeof request === 'object' ? request.text : undefined
    const requestTruncated = typeof request === 'object' && request.truncated
    const responseTruncated = typeof response === 'object' && response.truncated
    const responseText = hasData ? (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) : typeof response === 'object' ? response.text : undefined
    renderBody(requestBody, request, requestTruncated ? '复制截断请求体' : '复制请求体', requestText)
    renderBody(responseBody, response,
      hasData ? '复制响应 data' : responseTruncated ? '复制截断响应体' : '复制响应体', responseText)
    const complete = (body: CapturedBody) => body === 'none' || (typeof body === 'object' && !body.truncated)
    copyBoth.disabled = !(complete(request) && complete(response)) || (request === 'none' && response === 'none')
    copyBoth.onclick = copyBoth.disabled ? null : () => copy(JSON.stringify({
      requestBody: jsonOrText(request), responseData: data,
    }, null, 2))
  }

  function renderList(rows: RequestRow[], selected: number | null) {
    const signature = JSON.stringify([rows, selected])
    if (signature === listSignature) return
    listSignature = signature
    const focusedId = shadow.activeElement?.getAttribute('data-id')
    const scrollTop = list.scrollTop
    let focusedButton: HTMLButtonElement | undefined
    const items = rows.map((row) => {
      const item = button('request')
      item.dataset.id = String(row.id)
      item.setAttribute('aria-current', String(row.id === selected))
      item.title = row.url
      const meta = element('span', 'request-meta')
      const status = element('span', 'status', row.status === null ? '等待中' : row.status === 0 ? '失败' : String(row.status))
      status.dataset.error = String(row.status !== null && (row.status === 0 || row.status >= 400))
      meta.append(element('strong', '', row.method + ' / ' + row.kind), status)
      let path = row.url
      try {
        const parsed = new URL(row.url)
        path = parsed.pathname + parsed.search
      } catch {}
      item.append(meta, element('span', 'request-url', path))
      item.onclick = () => {
        if (selectedId === row.id) return
        selectedId = row.id
        revision = null
        generation++
        selectedSignature = ''
        detail.setAttribute('aria-busy', 'true')
        copyBoth.disabled = true
        requestBody.copy.disabled = true
        responseBody.copy.disabled = true
        detail.scrollTop = 0
        refresh()
      }
      if (item.dataset.id === focusedId) focusedButton = item
      return item
    })
    list.replaceChildren(...items)
    focusedButton?.focus({ preventScroll: true })
    list.scrollTop = scrollTop
  }

  async function copy(text: string) {
    const current = generation
    let copied = false
    try {
      const result = await chrome.runtime.sendMessage({ target: 'network-panel', type: 'copy', text })
      copied = Boolean(result?.ok)
    } catch {}
    if (generation !== current) return
    feedback.dataset.error = String(!copied)
    feedback.textContent = copied ? '已复制' : '复制失败，请重试'
  }

  async function refresh() {
    clearTimeout(readTimer)
    if (panel.hidden || pendingRead) return
    const current = generation
    pendingRead = true
    try {
      if (!(await fodNetworkRules.ready) && !(await fodNetworkRules.sync())) throw new Error()
      if (current !== generation) return
      const result = await chrome.runtime.sendMessage({
        target: 'network-panel', type: 'snapshot', selectedId, revision,
      })
      if (current !== generation) return
      if (!result?.ok) throw new Error()
      const snapshot: NetworkSnapshot = result.data
      if (!snapshot.rows) return
      revision = snapshot.revision
      count.textContent = snapshot.rows.length + ' / 50'
      if (!snapshot.selected) {
        setMessage('暂无请求。操作页面后在这里查看。')
        return
      }
      selectedId = snapshot.selected.id
      setMessage('')
      renderList(snapshot.rows, selectedId)
      renderSelection(snapshot.selected)
    } catch {
      if (current === generation) {
        revision = null
        setMessage('暂时无法读取请求。请刷新页面后重试。')
      }
    } finally {
      pendingRead = false
      if (!panel.hidden) readTimer = window.setTimeout(refresh, current === generation ? 500 : 0)
    }
  }

  function toggle(open: boolean) {
    generation++
    panel.hidden = !open
    launcher.setAttribute('aria-expanded', String(open))
    if (open) {
      setMessage('正在读取请求…')
      close.focus()
      refresh()
    } else {
      clearTimeout(readTimer)
      revision = null
      selectedId = null
      selectedSignature = ''
      listSignature = ''
      list.replaceChildren()
      count.textContent = ''
      url.textContent = ''
      feedback.textContent = ''
      requestBody.body.textContent = ''
      requestBody.copy.onclick = null
      responseBody.body.textContent = ''
      responseBody.copy.onclick = null
      copyBoth.onclick = null
      launcher.focus()
    }
  }

  launcher.onclick = () => toggle(panel.hidden)
  close.onclick = () => toggle(false)
  rules.onclick = async () => {
    const current = generation
    try {
      const result = await chrome.runtime.sendMessage({ target: 'network-panel', type: 'open-options' })
      if (result?.ok) return
    } catch {}
    if (current === generation) {
      revision = null
      setMessage('暂时无法打开规则设置，请重试。')
    }
  }
  shadow.addEventListener('keydown', (event) => {
    if (event instanceof KeyboardEvent && event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation()
      toggle(false)
    }
  })
})()
