function copyText(text: string) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)

  try {
    textarea.select()
    return document.execCommand('copy')
  } finally {
    textarea.remove()
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen' || message.type !== 'copy-to-clipboard') {
    return false
  }

  try {
    const copied = copyText(message.text)
    sendResponse({
      ok: copied,
      error: copied ? undefined : 'document.execCommand("copy") returned false',
    })
  } catch (error) {
    sendResponse({ ok: false, error: String(error) })
  }

  return false
})
