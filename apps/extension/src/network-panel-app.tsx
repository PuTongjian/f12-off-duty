import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { CapturedBody, NetworkRecordEdit, NetworkSnapshot, RequestEntry, RequestOrder, RequestRow } from './network-types.ts'

type PanelMessageResult = { ok: boolean; data?: NetworkSnapshot }
type PanelMessage = { target: 'network-panel'; type: 'snapshot'; revision: number | null }
type RequestMessage = { target: 'network-panel'; type: 'get'; id: number }

declare global {
  var fodNetworkRules: { readonly ready: Promise<boolean>; sync: () => Promise<boolean> }
}

function sendSnapshot(revision: number | null) {
  const message: PanelMessage = { target: 'network-panel', type: 'snapshot', revision }
  return chrome.runtime.sendMessage(message) as Promise<PanelMessageResult>
}

function sendRequest(id: number) {
  const message: RequestMessage = { target: 'network-panel', type: 'get', id }
  return chrome.runtime.sendMessage(message) as Promise<{ ok: boolean; data?: RequestEntry | null }>
}

function jsonOrText(body: CapturedBody): unknown {
  if (typeof body !== 'object' || body.truncated) return undefined
  try {
    return JSON.parse(body.text)
  } catch {
    return body.text
  }
}

function decodedResponse(body: CapturedBody) {
  const response = jsonOrText(body)
  if (response !== null && typeof response === 'object' && 'data' in response && Object.hasOwn(response, 'data')) {
    return response.data
  }
  return typeof body === 'object' ? body.text : undefined
}

function responseCopyValue(body: CapturedBody): string | undefined {
  const value = decodedResponse(body)
  if (value === undefined) return undefined
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

export function RequestList({
  rows,
  selectedId,
  onSelect,
  onRemove,
  onCopyRequest,
}: {
  rows: RequestRow[]
  selectedId: number | null
  onSelect: (row: RequestRow) => void
  onRemove: (id: number) => void
  onCopyRequest: (row: RequestRow) => void
}) {
  const [openId, setOpenId] = React.useState<number | null>(null)

  if (rows.length === 0) {
    return <p className="empty" role="status">没有匹配的请求。</p>
  }

  return (
    <ul className="requests" aria-label="最近请求">
      {rows.map((row) => (
        <li
          className="request-row request-item"
          key={row.id}
          onContextMenu={(event) => {
            event.preventDefault()
            setOpenId(row.id)
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setOpenId((current) => current === row.id ? null : current)
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || openId !== row.id) return
            event.stopPropagation()
            setOpenId(null)
            event.currentTarget.querySelector<HTMLButtonElement>('.request-actions-button')?.focus()
          }}
        >
          <button
            className="request"
            type="button"
            aria-current={row.id === selectedId}
            title={row.url}
            onClick={() => onSelect(row)}
          >
            <span className="request-main">
              <span className="request-route" aria-hidden="true">
                <i />
                <i />
              </span>
              <span className="request-copy">
                <span className="request-meta">
                  <strong>{row.method}</strong>
                  <span className="status" data-error={String(row.status !== null && (row.status === 0 || row.status >= 400))}>
                    {row.status === null ? '等待中' : row.status === 0 ? '失败' : row.status}
                  </span>
                </span>
                <span className="request-url">{row.url}</span>
                <span className="page-url" title={row.pageUrl}>页面 {row.pageUrl}</span>
              </span>
            </span>
          </button>
          <button
            className="toolbar-button request-actions-button"
            type="button"
            aria-label={`请求操作：${row.url}`}
            aria-expanded={openId === row.id}
            onClick={() => setOpenId(openId === row.id ? null : row.id)}
          >
            ⋯
          </button>
          {openId === row.id && (
            <div className="request-actions">
              <button className="toolbar-button" type="button" autoFocus onClick={() => {
                setOpenId(null)
                onCopyRequest(row)
              }}>
                复制请求体
              </button>
              <button className="toolbar-button" type="button" onClick={() => {
                setOpenId(null)
                onRemove(row.id)
              }}>
                删除请求
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

function formatBody(body: CapturedBody) {
  if (typeof body === 'object') return body.text || '（空）'
  return ({
    pending: '正在读取…',
    none: '无正文',
    unavailable: '正文不可用',
    unsupported: '此正文类型仅记录请求信息',
  } satisfies Record<Exclude<CapturedBody, { text: string; truncated: boolean }>, string>)[body]
}

function BodySection({ title, body }: { title: string; body: CapturedBody }) {
  return (
    <section className="payload">
      <h3>{title}</h3>
      {typeof body === 'object' && body.truncated && <p className="truncated">正文超过 128 KiB，已截断</p>}
      <pre className={typeof body === 'object' ? 'body' : 'body muted'}>{formatBody(body)}</pre>
    </section>
  )
}

export function RequestDetails({ entry, onClose, onCopy, feedback }: {
  entry: RequestEntry
  onClose: () => void
  onCopy: (text: string | undefined) => void
  feedback: string
}) {
  const dialog = React.useRef<HTMLDivElement>(null)
  const restoreFocus = React.useRef<HTMLElement | null>(null)

  React.useEffect(() => {
    restoreFocus.current = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      restoreFocus.current?.focus()
    }
  }, [onClose])

  const requestText = typeof entry.request === 'object' ? entry.request.text : undefined
  const responseText = typeof entry.response === 'object' ? entry.response.text : undefined
  const requestCanCopyTogether = entry.request === 'none' || (typeof entry.request === 'object' && !entry.request.truncated)
  const responseCanCopyTogether = entry.response === 'none' || (typeof entry.response === 'object' && !entry.response.truncated)

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={dialog} className="detail-dialog" role="dialog" aria-modal="true" aria-label="请求详情" tabIndex={-1}>
        <header className="dialog-heading">
          <div>
            <h2>{entry.method} / {entry.status ?? '等待中'}</h2>
            <p className="detail-url">{entry.url}</p>
            <p className="page-url detail-page-url">页面 {entry.pageUrl}</p>
          </div>
          <button className="toolbar-button" type="button" onClick={onClose}>关闭</button>
        </header>
        <div className="dialog-content">
          <section className="payload">
            <h3>请求头（应用设置）</h3>
            <pre className="body">{Object.keys(entry.headers).length ? JSON.stringify(entry.headers, null, 2) : '无请求头'}</pre>
          </section>
          <BodySection title="请求体" body={entry.request} />
          <BodySection title="响应体" body={entry.response} />
        </div>
        <footer className="detail-actions">
          <span className="feedback" role="status">{feedback}</span>
          <button className="toolbar-button" type="button" disabled={requestText === undefined} onClick={() => onCopy(requestText)}>复制请求体</button>
          <button className="toolbar-button" type="button" disabled={responseText === undefined} onClick={() => onCopy(responseText)}>复制响应体</button>
          <button className="toolbar-button" type="button" disabled={responseText === undefined} onClick={() => onCopy(responseCopyValue(entry.response))}>复制响应 data</button>
          <button className="toolbar-button" type="button"
            disabled={!requestCanCopyTogether || !responseCanCopyTogether || (entry.request === 'none' && entry.response === 'none')}
            onClick={() => onCopy(JSON.stringify({
              requestBody: entry.request === 'none' ? null : jsonOrText(entry.request),
              responseData: decodedResponse(entry.response),
            }, null, 2))}>复制两者</button>
        </footer>
      </section>
    </div>
  )
}

function NetworkPanel({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = React.useState<Extract<NetworkSnapshot, { rows: RequestRow[] }> | null>(null)
  const [selectedId, setSelectedId] = React.useState<number | null>(null)
  const [selected, setSelected] = React.useState<RequestEntry | null>(null)
  const [failure, setFailure] = React.useState(false)
  const [feedback, setFeedback] = React.useState('')
  const [urlSearch, setUrlSearch] = React.useState('')
  const [order, setOrder] = React.useState<RequestOrder>('desc')
  const [editError, setEditError] = React.useState('')
  const [refreshKey, refreshAfterEdit] = React.useReducer((key: number) => key + 1, 0)
  const search = React.useRef<HTMLInputElement>(null)
  const revision = React.useRef<number | null>(null)

  React.useEffect(() => {
    let active = true
    let timer = 0

    async function refresh() {
      try {
        if (!(await fodNetworkRules.ready) && !(await fodNetworkRules.sync())) throw new Error()
        const result = await sendSnapshot(revision.current)
        if (!active) return
        if (!result.ok) throw new Error()
        const next = result.data
        if (next?.rows) {
          revision.current = next.revision
          setSnapshot(next)
          setSelectedId((current) => current !== null && !next.rows?.some((row) => row.id === current) ? null : current)
        }
        setFailure(false)
      } catch {
        if (active) {
          setFailure(true)
          setFeedback('暂时无法读取请求。请刷新页面后重试。')
        }
      } finally {
        if (active) timer = window.setTimeout(refresh, 500)
      }
    }

    void refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [refreshKey])

  React.useEffect(() => {
    if (selectedId === null) {
      setSelected(null)
      return
    }
    const requestId = selectedId
    let active = true
    let timer = 0
    async function refreshSelected() {
      try {
        const result = await sendRequest(requestId)
        if (active && result.ok) setSelected(result.data ?? null)
      } catch {
        if (active) setSelected(null)
      } finally {
        if (active) timer = window.setTimeout(refreshSelected, 500)
      }
    }
    setSelected(null)
    void refreshSelected()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [selectedId])

  const rows = snapshot?.rows ?? []
  const needle = urlSearch.toLowerCase()
  const visibleRows = rows.filter((row) => row.url.toLowerCase().includes(needle)).sort((left, right) => {
    const timeDifference = left.startedAt - right.startedAt
    return timeDifference === 0 ? left.id - right.id : order === 'asc' ? timeDifference : -timeDifference
  })
  const closeDetails = React.useCallback(() => setSelectedId(null), [])

  async function editRecords(edit: NetworkRecordEdit) {
    setEditError('')
    try {
      const result = await chrome.runtime.sendMessage({ target: 'network-panel', ...edit })
      if (!result?.ok) throw new Error()
      revision.current = null
      refreshAfterEdit()
    } catch {
      setEditError(edit.type === 'clear' ? '清空失败，请重试。' : '删除失败，请重试。')
    }
  }

  async function copy(text: string | undefined) {
    if (text === undefined) return
    try {
      const result = await chrome.runtime.sendMessage({ target: 'network-panel', type: 'copy', text })
      setFeedback(result?.ok ? '已复制' : '复制失败，请重试')
    } catch {
      setFeedback('复制失败，请重试')
    }
  }

  async function openRules() {
    try {
      const result = await chrome.runtime.sendMessage({ target: 'network-panel', type: 'open-options' })
      if (!result?.ok) setFeedback('暂时无法打开规则设置，请重试。')
    } catch {
      setFeedback('暂时无法打开规则设置，请重试。')
    }
  }

  function copyRequestBody(row: RequestRow) {
    void (async () => {
      try {
        const result = await sendRequest(row.id)
        if (result.ok && typeof result.data?.request === 'object') await copy(result.data.request.text)
        else setFeedback('请求体不可用')
      } catch {
        setFeedback('复制失败，请重试')
      }
    })()
  }

  return (
    <section className="panel" aria-label="网络请求">
      <header className="heading">
        <h1>网络请求</h1>
        <span className="count">{rows.length} / 50</span>
        <span className="feedback" role="status">{feedback}</span>
        <button className="toolbar-button" type="button" onClick={() => void openRules()}>规则设置</button>
        <button className="toolbar-button close" type="button" onClick={onClose}>关闭</button>
      </header>
      <div className="list-tools">
        <input
          className="request-search"
          type="search"
          aria-label="搜索请求 URL"
          placeholder="搜索请求 URL"
          ref={search}
          value={urlSearch}
          onChange={(event) => setUrlSearch(event.currentTarget.value)}
        />
        <button
          className="toolbar-button"
          type="button"
          aria-label={order === 'desc' ? '请求排序：倒序' : '请求排序：正序'}
          onClick={() => setOrder(order === 'desc' ? 'asc' : 'desc')}
        >
          {order === 'desc' ? '倒序' : '正序'}
        </button>
        <button
          className="toolbar-button"
          type="button"
          disabled={rows.length === 0}
          onClick={() => void editRecords({ type: 'clear' })}
        >
          清空
        </button>
      </div>
      {editError && <p className="message" role="status">{editError}</p>}
      {failure ? (
        <p className="message" role="status">暂时无法读取请求。请刷新页面后重试。</p>
      ) : rows.length === 0 ? (
        <p className="message" role="status">暂无请求。操作页面后在这里查看。</p>
      ) : (
        <div className="workspace">
          <RequestList
            rows={visibleRows}
            selectedId={selectedId}
            onRemove={(id) => {
              search.current?.focus()
              void editRecords({ type: 'remove', id })
            }}
            onCopyRequest={copyRequestBody}
            onSelect={(row) => {
              setSelectedId(row.id)
              setFeedback('')
            }}
          />
          {selectedId !== null && selected && <RequestDetails entry={selected} onClose={closeDetails} onCopy={(text) => void copy(text)} feedback={feedback} />}
        </div>
      )}
    </section>
  )
}

export function mountNetworkPanel(container: HTMLElement, onClose: () => void) {
  const root: Root = createRoot(container)
  root.render(<NetworkPanel onClose={onClose} />)
  return () => root.unmount()
}
