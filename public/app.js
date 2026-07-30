const elements = {
  loginView: document.querySelector('#login-view'),
  appView: document.querySelector('#app-view'),
  loginForm: document.querySelector('#login-form'),
  password: document.querySelector('#password'),
  togglePassword: document.querySelector('#toggle-password'),
  loginButton: document.querySelector('#login-button'),
  loginError: document.querySelector('#login-error'),
  logoutButton: document.querySelector('#logout-button'),
  refreshButton: document.querySelector('#refresh-button'),
  fileViewButton: document.querySelector('#file-view-button'),
  clipboardViewButton: document.querySelector('#clipboard-view-button'),
  fileWorkspace: document.querySelector('#file-workspace'),
  clipboardWorkspace: document.querySelector('#clipboard-workspace'),
  breadcrumbs: document.querySelector('#breadcrumbs'),
  fileList: document.querySelector('#file-list'),
  emptyState: document.querySelector('#empty-state'),
  fileInput: document.querySelector('#file-input'),
  dropZone: document.querySelector('#drop-zone'),
  uploadPanel: document.querySelector('#upload-panel'),
  uploadName: document.querySelector('#upload-name'),
  uploadDetail: document.querySelector('#upload-detail'),
  uploadProgress: document.querySelector('#upload-progress'),
  storagePercent: document.querySelector('#storage-percent'),
  storageProgress: document.querySelector('#storage-progress'),
  storageCopy: document.querySelector('#storage-copy'),
  clipboardForm: document.querySelector('#clipboard-form'),
  clipboardInput: document.querySelector('#clipboard-input'),
  clipboardSaveButton: document.querySelector('#clipboard-save-button'),
  clipboardCharacterCount: document.querySelector('#clipboard-character-count'),
  clipboardItemCount: document.querySelector('#clipboard-item-count'),
  clipboardList: document.querySelector('#clipboard-list'),
  clipboardEmptyState: document.querySelector('#clipboard-empty-state'),
  toastRegion: document.querySelector('#toast-region'),
  dialogBackdrop: document.querySelector('#dialog-backdrop'),
  dialogTitle: document.querySelector('#dialog-title'),
  dialogMessage: document.querySelector('#dialog-message'),
  dialogForm: document.querySelector('#dialog-form'),
  dialogInputLabel: document.querySelector('#dialog-input-label'),
  dialogInput: document.querySelector('#dialog-input'),
  dialogCancel: document.querySelector('#dialog-cancel'),
  dialogConfirm: document.querySelector('#dialog-confirm'),
}

const state = {
  csrfToken: '',
  currentPath: '',
  uploading: false,
  view: 'files',
}

let resolveDialog = null

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1024
    unit += 1
  } while (value >= 1024 && unit < units.length - 1)
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`
}

function formatDate(value) {
  const date = new Date(value)
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function joinPath(parent, name) {
  return parent ? `${parent}/${name}` : name
}

function showToast(message, type = 'success') {
  const toast = document.createElement('div')
  toast.className = `toast${type === 'error' ? ' error' : ''}`
  toast.textContent = message
  elements.toastRegion.append(toast)
  setTimeout(() => toast.remove(), 4200)
}

function closeDialog(value) {
  elements.dialogBackdrop.hidden = true
  const resolver = resolveDialog
  resolveDialog = null
  if (resolver) resolver(value)
}

function openDialog({ title, message, inputLabel = '', inputValue = '', confirmLabel = '确认', danger = false }) {
  if (resolveDialog) closeDialog(null)
  elements.dialogTitle.textContent = title
  elements.dialogMessage.textContent = message
  elements.dialogInputLabel.textContent = inputLabel
  elements.dialogInputLabel.hidden = !inputLabel
  elements.dialogInput.hidden = !inputLabel
  elements.dialogInput.required = Boolean(inputLabel)
  elements.dialogInput.value = inputValue
  elements.dialogConfirm.textContent = confirmLabel
  elements.dialogConfirm.classList.toggle('dialog-confirm-danger', danger)
  elements.dialogBackdrop.hidden = false
  setTimeout(() => (inputLabel ? elements.dialogInput : elements.dialogConfirm).focus(), 0)
  return new Promise((resolve) => { resolveDialog = resolve })
}

function showLogin() {
  elements.loginView.hidden = false
  elements.appView.hidden = true
  state.csrfToken = ''
  setTimeout(() => elements.password.focus(), 0)
}

function showApp() {
  elements.loginView.hidden = true
  elements.appView.hidden = false
}

async function switchView(view, { updateHash = true, refresh = true } = {}) {
  const nextView = view === 'clipboard' ? 'clipboard' : 'files'
  state.view = nextView
  const clipboardActive = nextView === 'clipboard'
  elements.fileWorkspace.hidden = clipboardActive
  elements.clipboardWorkspace.hidden = !clipboardActive
  elements.fileViewButton.classList.toggle('active', !clipboardActive)
  elements.clipboardViewButton.classList.toggle('active', clipboardActive)
  elements.fileViewButton.setAttribute('aria-selected', String(!clipboardActive))
  elements.clipboardViewButton.setAttribute('aria-selected', String(clipboardActive))
  if (updateHash) history.replaceState(null, '', clipboardActive ? '#clipboard' : '#files')
  if (!refresh) return
  if (clipboardActive) await loadClipboard()
  else await loadDirectory()
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {})
  if (options.body && typeof options.body !== 'string') {
    headers.set('Content-Type', 'application/json')
    options.body = JSON.stringify(options.body)
  }
  if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase()) && state.csrfToken) {
    headers.set('X-CSRF-Token', state.csrfToken)
  }
  const response = await fetch(path, { ...options, headers })
  const result = await response.json().catch(() => ({}))
  if (response.status === 401 && path !== '/api/session') showLogin()
  if (!response.ok) throw new Error(result.error || `请求失败（${response.status}）`)
  return result
}

function renderBreadcrumbs() {
  elements.breadcrumbs.replaceChildren()
  const parts = state.currentPath ? state.currentPath.split('/') : []
  const destinations = [{ name: '全部文件', path: '' }]
  parts.forEach((part, index) => destinations.push({
    name: part,
    path: parts.slice(0, index + 1).join('/'),
  }))

  destinations.forEach((entry, index) => {
    if (index) {
      const separator = document.createElement('span')
      separator.className = 'breadcrumb-separator'
      separator.textContent = '/'
      elements.breadcrumbs.append(separator)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `breadcrumb-button${index === destinations.length - 1 ? ' current' : ''}`
    button.textContent = entry.name
    button.addEventListener('click', () => loadDirectory(entry.path))
    elements.breadcrumbs.append(button)
  })
}

function iconFor(item) {
  if (item.type === 'directory') return '▰'
  const extension = item.name.includes('.') ? item.name.split('.').pop().toLowerCase() : ''
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'].includes(extension)) return '▧'
  if (['zip', '7z', 'rar', 'tar', 'gz'].includes(extension)) return '◇'
  if (['mp3', 'wav', 'flac', 'm4a'].includes(extension)) return '♪'
  if (['mp4', 'mkv', 'mov', 'webm'].includes(extension)) return '▶'
  return '▤'
}

function actionButton(label, symbol, handler, danger = false) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `row-action${danger ? ' danger' : ''}`
  button.title = label
  button.setAttribute('aria-label', label)
  button.textContent = symbol
  button.addEventListener('click', handler)
  return button
}

function renderItems(items) {
  elements.fileList.replaceChildren()
  elements.emptyState.hidden = items.length !== 0

  for (const item of items) {
    const row = document.createElement('div')
    row.className = 'file-row'

    const nameButton = document.createElement('button')
    nameButton.type = 'button'
    nameButton.className = 'file-name-button'
    const symbol = document.createElement('span')
    symbol.className = `file-symbol${item.type === 'file' ? ' file' : ''}`
    symbol.textContent = iconFor(item)
    const name = document.createElement('span')
    name.className = 'file-name'
    name.textContent = item.name
    nameButton.append(symbol, name)
    if (item.type === 'directory') {
      nameButton.title = '打开文件夹'
      nameButton.addEventListener('click', () => loadDirectory(item.path))
    } else {
      nameButton.title = '下载文件'
      nameButton.addEventListener('click', () => downloadFile(item.path))
    }

    const size = document.createElement('span')
    size.className = 'file-meta'
    size.textContent = item.type === 'directory' ? '文件夹' : formatBytes(item.size)
    const modified = document.createElement('span')
    modified.className = 'file-meta'
    modified.textContent = formatDate(item.modifiedAt)
    const actions = document.createElement('div')
    actions.className = 'row-actions'
    if (item.type === 'file') actions.append(actionButton('下载', '↓', () => downloadFile(item.path)))
    actions.append(
      actionButton('重命名', '✎', () => renameItem(item)),
      actionButton('删除', '×', () => deleteItem(item), true),
    )
    row.append(nameButton, size, modified, actions)
    elements.fileList.append(row)
  }
}

function clipboardAction(label, handler, danger = false) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `clipboard-action${danger ? ' danger' : ''}`
  button.textContent = label
  button.addEventListener('click', handler)
  return button
}

function renderClipboardItems(items) {
  elements.clipboardList.replaceChildren()
  elements.clipboardEmptyState.hidden = items.length !== 0
  elements.clipboardItemCount.textContent = `${items.length} 条`

  for (const item of items) {
    const card = document.createElement('article')
    card.className = 'clipboard-item'
    const header = document.createElement('header')
    header.className = 'clipboard-item-header'
    const meta = document.createElement('span')
    meta.className = 'clipboard-item-meta'
    meta.textContent = `${formatDate(item.createdAt)} · ${item.content.length.toLocaleString()} 个字符`
    const actions = document.createElement('div')
    actions.className = 'clipboard-item-actions'
    actions.append(
      clipboardAction('复制', () => copyClipboardText(item.content)),
      clipboardAction('删除', () => deleteClipboardItem(item), true),
    )
    const content = document.createElement('pre')
    content.className = 'clipboard-item-content'
    content.textContent = item.content
    header.append(meta, actions)
    card.append(header, content)
    elements.clipboardList.append(card)
  }
}

async function loadStorage() {
  const storage = await api('/api/storage')
  const percent = storage.quotaBytes > 0
    ? Math.min(100, Math.round((storage.usedBytes / storage.quotaBytes) * 100))
    : 0
  elements.storagePercent.textContent = `${percent}%`
  elements.storageProgress.style.width = `${percent}%`
  elements.storageCopy.textContent = `${formatBytes(storage.usedBytes)} / ${formatBytes(storage.quotaBytes)}`
}

async function loadDirectory(path = state.currentPath) {
  try {
    const result = await api(`/api/files?path=${encodeURIComponent(path)}`)
    state.currentPath = result.path
    renderBreadcrumbs()
    renderItems(result.items)
    await loadStorage()
  } catch (error) {
    showToast(error.message, 'error')
  }
}

async function loadClipboard() {
  try {
    const result = await api('/api/clipboard')
    renderClipboardItems(result.items)
  } catch (error) {
    showToast(error.message, 'error')
  }
}

async function copyClipboardText(content) {
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(content)
    } else {
      const helper = document.createElement('textarea')
      helper.value = content
      helper.setAttribute('readonly', '')
      helper.style.position = 'fixed'
      helper.style.opacity = '0'
      document.body.append(helper)
      helper.select()
      if (!document.execCommand('copy')) throw new Error('浏览器拒绝复制')
      helper.remove()
    }
    showToast('文字已复制到剪贴板')
  } catch {
    showToast('无法自动复制，请长按文字手动复制', 'error')
  }
}

async function deleteClipboardItem(item) {
  const preview = item.content.replace(/\s+/g, ' ').slice(0, 40)
  const confirmed = await openDialog({
    title: '删除这段文字？',
    message: `“${preview}${item.content.length > 40 ? '…' : ''}”将被永久删除。`,
    confirmLabel: '永久删除',
    danger: true,
  })
  if (!confirmed) return
  try {
    await api(`/api/clipboard/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
    showToast('文字记录已删除')
    await loadClipboard()
  } catch (error) {
    showToast(error.message, 'error')
  }
}

async function saveClipboardText() {
  const content = elements.clipboardInput.value
  if (!content.trim()) return
  elements.clipboardSaveButton.disabled = true
  try {
    await api('/api/clipboard', { method: 'POST', body: { content } })
    elements.clipboardInput.value = ''
    elements.clipboardCharacterCount.textContent = '0 / 100,000'
    showToast('文字已保存，可在其他设备复制')
    await loadClipboard()
  } catch (error) {
    showToast(error.message, 'error')
  } finally {
    elements.clipboardSaveButton.disabled = false
  }
}

function downloadFile(path) {
  const anchor = document.createElement('a')
  anchor.href = `/api/download?path=${encodeURIComponent(path)}`
  anchor.download = ''
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

async function createFolder() {
  const input = await openDialog({
    title: '新建文件夹',
    message: '文件夹会创建在当前所在位置。',
    inputLabel: '文件夹名称',
    confirmLabel: '创建',
  })
  if (!input) return
  try {
    await api('/api/folders', {
      method: 'POST',
      body: { path: joinPath(state.currentPath, input.trim()) },
    })
    showToast('文件夹已创建')
    await loadDirectory()
  } catch (error) {
    showToast(error.message, 'error')
  }
}

async function renameItem(item) {
  const input = await openDialog({
    title: '重命名',
    message: `为“${item.name}”输入一个新名称。`,
    inputLabel: '新名称',
    inputValue: item.name,
    confirmLabel: '保存',
  })
  if (!input || input.trim() === item.name) return
  try {
    await api('/api/files', {
      method: 'PATCH',
      body: {
        source: item.path,
        destination: joinPath(state.currentPath, input.trim()),
      },
    })
    showToast('已重命名')
    await loadDirectory()
  } catch (error) {
    showToast(error.message, 'error')
  }
}

async function deleteItem(item) {
  const label = item.type === 'directory' ? '文件夹及其中全部内容' : '文件'
  const confirmed = await openDialog({
    title: '永久删除？',
    message: `即将删除${label}“${item.name}”。此操作无法撤销。`,
    confirmLabel: '永久删除',
    danger: true,
  })
  if (!confirmed) return
  try {
    await api(`/api/files?path=${encodeURIComponent(item.path)}`, { method: 'DELETE' })
    showToast('已删除')
    await loadDirectory()
  } catch (error) {
    showToast(error.message, 'error')
  }
}

function uploadOne(file, queueIndex, queueLength) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const query = new URLSearchParams({ path: state.currentPath, name: file.name })
    request.open('POST', `/api/upload?${query}`)
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    request.setRequestHeader('X-CSRF-Token', state.csrfToken)
    elements.uploadName.textContent = file.name
    elements.uploadDetail.textContent = `第 ${queueIndex} / ${queueLength} 个 · 0%`
    elements.uploadProgress.style.width = '0%'
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return
      const percent = Math.round((event.loaded / event.total) * 100)
      elements.uploadDetail.textContent = `第 ${queueIndex} / ${queueLength} 个 · ${percent}% · ${formatBytes(event.loaded)} / ${formatBytes(event.total)}`
      elements.uploadProgress.style.width = `${percent}%`
    })
    request.addEventListener('load', () => {
      let result = {}
      try { result = JSON.parse(request.responseText) } catch { /* Keep generic error below. */ }
      if (request.status >= 200 && request.status < 300) resolve(result)
      else reject(new Error(result.error || `上传失败（${request.status}）`))
    })
    request.addEventListener('error', () => reject(new Error('网络连接中断，文件未上传完成')))
    request.addEventListener('abort', () => reject(new Error('上传已取消')))
    request.send(file)
  })
}

async function uploadFiles(fileList) {
  const files = [...fileList]
  if (!files.length || state.uploading) return
  state.uploading = true
  elements.uploadPanel.hidden = false
  let succeeded = 0
  try {
    for (let index = 0; index < files.length; index += 1) {
      try {
        await uploadOne(files[index], index + 1, files.length)
        succeeded += 1
      } catch (error) {
        showToast(`${files[index].name}：${error.message}`, 'error')
      }
    }
    if (succeeded) showToast(`已上传 ${succeeded} 个文件`)
    await loadDirectory()
  } finally {
    state.uploading = false
    elements.fileInput.value = ''
    setTimeout(() => { elements.uploadPanel.hidden = true }, 900)
  }
}

async function initialize() {
  try {
    const session = await api('/api/session')
    if (!session.authenticated) {
      showLogin()
      return
    }
    state.csrfToken = session.csrfToken
    showApp()
    state.currentPath = ''
    await switchView(location.hash === '#clipboard' ? 'clipboard' : 'files')
  } catch (error) {
    showLogin()
    elements.loginError.textContent = error.message
  }
}

elements.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  elements.loginButton.disabled = true
  elements.loginError.textContent = ''
  try {
    const session = await api('/api/session', {
      method: 'POST',
      body: { password: elements.password.value },
    })
    state.csrfToken = session.csrfToken
    elements.password.value = ''
    showApp()
    state.currentPath = ''
    await switchView(location.hash === '#clipboard' ? 'clipboard' : 'files')
  } catch (error) {
    elements.loginError.textContent = error.message
  } finally {
    elements.loginButton.disabled = false
  }
})

elements.togglePassword.addEventListener('click', () => {
  const visible = elements.password.type === 'text'
  elements.password.type = visible ? 'password' : 'text'
  elements.togglePassword.textContent = visible ? '显示' : '隐藏'
  elements.togglePassword.setAttribute('aria-label', visible ? '显示密码' : '隐藏密码')
})

elements.dialogForm.addEventListener('submit', (event) => {
  event.preventDefault()
  closeDialog(elements.dialogInput.hidden ? true : elements.dialogInput.value.trim())
})
elements.dialogCancel.addEventListener('click', () => closeDialog(null))
elements.dialogBackdrop.addEventListener('click', (event) => {
  if (event.target === elements.dialogBackdrop) closeDialog(null)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !elements.dialogBackdrop.hidden) closeDialog(null)
})

elements.logoutButton.addEventListener('click', async () => {
  try { await api('/api/session', { method: 'DELETE' }) } catch { /* Local logout still applies. */ }
  showLogin()
})

elements.fileViewButton.addEventListener('click', () => switchView('files'))
elements.clipboardViewButton.addEventListener('click', () => switchView('clipboard'))
elements.refreshButton.addEventListener('click', () => (
  state.view === 'clipboard' ? loadClipboard() : loadDirectory()
))
elements.clipboardForm.addEventListener('submit', (event) => {
  event.preventDefault()
  saveClipboardText()
})
elements.clipboardInput.addEventListener('input', () => {
  elements.clipboardCharacterCount.textContent = `${elements.clipboardInput.value.length.toLocaleString()} / 100,000`
})
elements.clipboardInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    elements.clipboardForm.requestSubmit()
  }
})
window.addEventListener('hashchange', () => {
  if (!elements.appView.hidden) switchView(location.hash === '#clipboard' ? 'clipboard' : 'files', { updateHash: false })
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.view === 'clipboard' && !elements.appView.hidden) loadClipboard()
})
for (const id of ['upload-button', 'upload-button-side', 'empty-upload-button']) {
  document.querySelector(`#${id}`).addEventListener('click', () => elements.fileInput.click())
}
for (const id of ['new-folder-button', 'new-folder-button-side']) {
  document.querySelector(`#${id}`).addEventListener('click', createFolder)
}
elements.fileInput.addEventListener('change', () => uploadFiles(elements.fileInput.files))
elements.dropZone.addEventListener('click', () => elements.fileInput.click())
elements.dropZone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    elements.fileInput.click()
  }
})
for (const eventName of ['dragenter', 'dragover']) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault()
    elements.dropZone.classList.add('dragging')
  })
}
for (const eventName of ['dragleave', 'drop']) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault()
    elements.dropZone.classList.remove('dragging')
  })
}
elements.dropZone.addEventListener('drop', (event) => uploadFiles(event.dataTransfer.files))

initialize()
