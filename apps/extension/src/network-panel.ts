(() => {
  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = chrome.runtime.getURL('network-panel.css')

  const launcher = document.createElement('button')
  launcher.type = 'button'
  launcher.className = 'launcher'
  launcher.textContent = '网络'
  launcher.setAttribute('aria-label', '网络请求')
  launcher.setAttribute('aria-expanded', 'false')

  const panel = document.createElement('div')
  panel.className = 'panel-root'
  panel.hidden = true

  shadow.append(panel, launcher)
  document.documentElement.append(host)

  let unmount: (() => void) | undefined
  let loading: Promise<typeof import('./network-panel-app.tsx')> | undefined
  let styleLoading: Promise<void> | undefined
  let generation = 0

  launcher.addEventListener('click', async () => {
    const open = panel.hidden
    const current = ++generation
    panel.hidden = !open
    launcher.setAttribute('aria-expanded', String(open))
    if (!open) {
      unmount?.()
      unmount = undefined
      return
    }

    try {
      if (!style.isConnected) {
        styleLoading ??= new Promise<void>((resolve, reject) => {
          style.addEventListener('load', () => resolve(), { once: true })
          style.addEventListener('error', () => reject(new Error('Could not load panel styles')), { once: true })
          shadow.prepend(style)
        }).catch((error: unknown) => {
          style.remove()
          styleLoading = undefined
          throw error
        })
        await styleLoading
      }
      if (!loading) {
        loading = import(chrome.runtime.getURL('network-panel-app.js'))
          .finally(() => { loading = undefined })
      }
      const app = await loading
      if (current !== generation || panel.hidden) return
      unmount = app.mountNetworkPanel(panel, () => launcher.click())
    } catch {
      if (current !== generation || panel.hidden) return
      panel.textContent = '面板暂时无法加载，请刷新页面后重试。'
    }
  })

  shadow.addEventListener('keydown', (event) => {
    if (event instanceof KeyboardEvent && event.key === 'Escape' && !panel.hidden) launcher.click()
  })
})()
