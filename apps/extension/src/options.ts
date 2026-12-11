import { readNetworkRules } from './network-rules.ts'

const form = document.querySelector('form')!
const include = form.querySelector<HTMLTextAreaElement>('#include')!
const ignore = form.querySelector<HTMLTextAreaElement>('#ignore')!
const save = form.querySelector('button')!
const status = document.querySelector('#status')!

function showStatus(message: string, error = false) {
  status.textContent = message
  status.toggleAttribute('data-error', error)
}

function parseRules(field: HTMLTextAreaElement) {
  const rules = field.value.split('\n').map((line) => line.trim()).filter(Boolean)
  const invalid = rules.find((rule) => !/^(?:\/|[a-z][a-z\d+.-]*:)[^\s*]*\*?$|^\*$/i.test(rule))
  if (invalid !== undefined) {
    field.focus()
    throw new Error('请检查规则格式：' + invalid)
  }
  return [...new Set(rules)]
}

form.addEventListener('input', () => showStatus(''))
form.addEventListener('submit', async (event) => {
  event.preventDefault()
  let networkRules
  try {
    networkRules = { include: parseRules(include), ignore: parseRules(ignore) }
  } catch (error) {
    showStatus(error instanceof Error ? error.message : String(error), true)
    return
  }

  save.disabled = true
  showStatus('正在保存…')
  try {
    await chrome.storage.local.set({ networkRules })
    showStatus('已保存')
  } catch {
    showStatus('保存失败，请重试。', true)
  } finally {
    save.disabled = false
  }
})

try {
  const rules = await readNetworkRules()
  include.value = rules.include.join('\n')
  ignore.value = rules.ignore.join('\n')
  include.disabled = ignore.disabled = save.disabled = false
} catch {
  showStatus('无法读取规则，请刷新设置页后重试。', true)
}
