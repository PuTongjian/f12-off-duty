import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { readNetworkRules } from './network-rules.ts'
import type { NetworkRules } from './network-types.ts'

type RuleDraft = Record<keyof NetworkRules, string>
type Status = { text: string; error?: boolean }

const rulePattern = /^(?:\/|[a-z][a-z\d+.-]*:)[^\s*]*\*?$|^\*$/i

function Options() {
  const [draft, setDraft] = useState<RuleDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<Status>({ text: '正在读取规则…' })
  const disabled = !draft || saving

  useEffect(() => {
    let active = true
    readNetworkRules().then((rules) => {
      if (!active) return
      setDraft({ include: rules.include.join('\n'), ignore: rules.ignore.join('\n') })
      setStatus({ text: '' })
    }).catch(() => {
      if (active) setStatus({ text: '无法读取规则，请刷新设置页后重试。', error: true })
    })
    return () => { active = false }
  }, [])

  function updateDraft(field: keyof RuleDraft, value: string) {
    setDraft((current) => current && { ...current, [field]: value })
    setStatus({ text: '' })
  }

  async function saveRules(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving) return

    const networkRules: NetworkRules = { include: [], ignore: [] }
    for (const field of ['include', 'ignore'] as const) {
      const rules = draft[field].split('\n').map((line) => line.trim()).filter(Boolean)
      const invalid = rules.find((rule) => !rulePattern.test(rule))
      if (invalid !== undefined) {
        const input = event.currentTarget.elements.namedItem(field)
        if (input instanceof HTMLTextAreaElement) input.focus()
        setStatus({ text: '请检查规则格式：' + invalid, error: true })
        return
      }
      networkRules[field] = [...new Set(rules)]
    }

    setSaving(true)
    setStatus({ text: '正在保存…' })
    try {
      await chrome.storage.local.set({ networkRules })
      setStatus({ text: '已保存' })
    } catch {
      setStatus({ text: '保存失败，请重试。', error: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <main>
      <header className="heading">
        <h1>网络请求规则</h1>
      </header>
      <form onSubmit={saveRules}>
        <div className="fields">
          <p id="syntax">每行一条规则。填写完整 URL 或以 <code>/</code> 开头的路径。末尾加 <code>*</code> 可匹配前缀，例如 <code>/api/*</code>。路径规则会跳过查询参数。</p>
          <div className="field">
            <label htmlFor="include">匹配规则</label>
            <p id="include-help">留空时记录所有 Fetch/XHR 请求。</p>
            <textarea
              id="include"
              name="include"
              rows={4}
              spellCheck={false}
              aria-describedby="include-help syntax"
              disabled={disabled}
              value={draft?.include ?? ''}
              onChange={(event) => updateDraft('include', event.currentTarget.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ignore">忽略规则</label>
            <p id="ignore-help">命中任一忽略规则的请求会被排除。忽略规则优先。</p>
            <textarea
              id="ignore"
              name="ignore"
              rows={4}
              spellCheck={false}
              aria-describedby="ignore-help syntax"
              disabled={disabled}
              value={draft?.ignore ?? ''}
              onChange={(event) => updateDraft('ignore', event.currentTarget.value)}
            />
          </div>
        </div>
        <footer className="actions">
          <p role="status" data-error={status.error}>{status.text}</p>
          <button type="submit" disabled={disabled}>保存规则</button>
        </footer>
      </form>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Options />)
