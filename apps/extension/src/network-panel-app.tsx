import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { CapturedBody, NetworkSnapshot, RequestEntry, RequestRow } from './network-types.ts'

type PanelMessageResult = { ok: boolean; data?: NetworkSnapshot }
type PanelMessage = { target: 'network-panel'; type: 'snapshot'; selectedId: number | null; revision: number | null }

declare global {
  var fodNetworkRules: { readonly ready: Promise<boolean>; sync: () => Promise<boolean> }
}

function sendSnapshot(selectedId: number | null, revision: number | null) {
  const message: PanelMessage = { target: 'network-panel', type: 'snapshot', selectedId, revision }
  return chrome.runtime.sendMessage(message) as Promise<PanelMessageResult>
}

export function RequestList({
  rows,
  selectedId,
  onSelect,
}: {
  rows: RequestRow[]
  selectedId: number | null
  onSelect: (row: RequestRow) => void
}) {
  if (rows.length === 0) {
    return <p className="empty">暂无请求。操作页面后在这里查看。</p>
  }

  return (
    <ul className="requests" aria-label="最近请求">
      {rows.map((row) => (
        <li key={row.id}>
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

function RequestDetails({ entry }: { entry: RequestEntry }) {
  return (
    <section className="detail" aria-label="请求详情">
      <h2>{entry.method} / {entry.status ?? '等待中'}</h2>
      <p className="detail-url">{entry.url}</p>
      <p className="page-url detail-page-url">页面 {entry.pageUrl}</p>
      <BodySection title="请求体" body={entry.request} />
      <BodySection title="响应体" body={entry.response} />
    </section>
  )
}

function NetworkPanel({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = React.useState<Extract<NetworkSnapshot, { rows: RequestRow[] }> | null>(null)
  const [selectedId, setSelectedId] = React.useState<number | null>(null)
  const [failure, setFailure] = React.useState(false)
  const [feedback, setFeedback] = React.useState('')
  const revision = React.useRef<number | null>(null)

  React.useEffect(() => {
    let active = true
    let timer = 0

    async function refresh() {
      try {
        if (!(await fodNetworkRules.ready) && !(await fodNetworkRules.sync())) throw new Error()
        const result = await sendSnapshot(selectedId, revision.current)
        if (!result.ok) throw new Error()
        const next = result.data
        if (next?.rows && active) {
          revision.current = next.revision
          setSnapshot(next)
          setSelectedId((current) => next.rows?.some((row) => row.id === current)
            ? current
            : next.selected?.id ?? next.rows?.[0]?.id ?? null)
          setFailure(false)
        }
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
  }, [selectedId])

  const rows = snapshot?.rows ?? []
  const selected = snapshot?.selected && snapshot.selected.id === selectedId ? snapshot.selected : null

  function jsonOrText(body: CapturedBody): unknown {
    if (typeof body !== 'object' || body.truncated) return undefined
    try {
      return JSON.parse(body.text)
    } catch {
      return body.text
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

  return (
    <section className="panel" aria-label="网络请求">
      <header className="heading">
        <h1>网络请求</h1>
        <span className="count">{rows.length} / 50</span>
        <button className="toolbar-button" type="button" onClick={() => void openRules()}>规则设置</button>
        <button className="toolbar-button close" type="button" onClick={onClose}>关闭</button>
      </header>
      {failure ? (
        <p className="message" role="status">暂时无法读取请求。请刷新页面后重试。</p>
      ) : rows.length === 0 ? (
        <p className="message" role="status">暂无请求。操作页面后在这里查看。</p>
      ) : (
        <div className="workspace">
          <RequestList
            rows={rows}
            selectedId={selectedId}
            onSelect={(row) => {
              setSelectedId(row.id)
              setFeedback('')
            }}
          />
          {selected ? (
            <div className="detail-pane">
              <RequestDetails entry={selected} />
              <div className="detail-actions">
                <span className="feedback" role="status">{feedback}</span>
                <button className="toolbar-button" type="button" disabled={typeof selected.request !== 'object'}
                  onClick={() => void copy(typeof selected.request === 'object' ? selected.request.text : undefined)}>
                  复制请求体
                </button>
                <button className="toolbar-button" type="button" disabled={responseCopyValue(selected.response) === undefined}
                  onClick={() => void copy(responseCopyValue(selected.response))}>
                  复制响应 data
                </button>
                <button
                  className="toolbar-button"
                  type="button"
                  disabled={
                    !(selected.request === 'none' || (typeof selected.request === 'object' && !selected.request.truncated)) ||
                    !(selected.response === 'none' || (typeof selected.response === 'object' && !selected.response.truncated)) ||
                    (selected.request === 'none' && selected.response === 'none')
                  }
                  onClick={() => {
                    const responseData = decodedResponse(selected.response)
                    const requestBody = selected.request === 'none' ? null : jsonOrText(selected.request)
                    void copy(JSON.stringify({ requestBody, responseData }, null, 2))
                  }}
                >
                  复制两者
                </button>
              </div>
            </div>
          ) : <div className="detail-pane"><p className="empty">正在读取请求…</p></div>}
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
