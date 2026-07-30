import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../src/app.mjs'
import { loadConfig } from '../src/config.mjs'

let baseUrl
let cookie
let csrfToken
let service
let server
let temporaryDirectory

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {})
  if (cookie) headers.set('Cookie', cookie)
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers })
  const body = await response.json().catch(() => null)
  return { response, body }
}

before(async () => {
  temporaryDirectory = await mkdtemp(resolve(tmpdir(), 'file-relay-test-'))
  const config = loadConfig({
    password: 'a-test-password-with-24-chars',
    storageRoot: temporaryDirectory,
    quotaBytes: 1024 * 1024,
    maxFileBytes: 512 * 1024,
    reserveBytes: 0,
    sessionTtlMs: 60_000,
  })
  service = await createApp(config)
  server = await new Promise((resolveServer) => {
    const instance = service.app.listen(0, '127.0.0.1', () => resolveServer(instance))
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  service.close()
  await new Promise((resolveServer) => server.close(resolveServer))
  await rm(temporaryDirectory, { recursive: true, force: true })
})

test('健康检查公开，但文件列表需要登录', async () => {
  const health = await request('/api/health')
  assert.equal(health.response.status, 200)
  assert.equal(health.body.ok, true)

  const files = await request('/api/files')
  assert.equal(files.response.status, 401)
  assert.equal(files.body.code, 'AUTH_REQUIRED')
})

test('拒绝错误密码并接受正确密码', async () => {
  const wrong = await request('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'incorrect-password' }),
  })
  assert.equal(wrong.response.status, 401)

  const login = await request('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'a-test-password-with-24-chars' }),
  })
  assert.equal(login.response.status, 200)
  assert.equal(login.body.authenticated, true)
  assert.ok(login.body.csrfToken)
  cookie = login.response.headers.get('set-cookie').split(';', 1)[0]
  csrfToken = login.body.csrfToken
})

test('写操作需要 CSRF 令牌', async () => {
  const result = await request('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'blocked' }),
  })
  assert.equal(result.response.status, 403)
  assert.equal(result.body.code, 'CSRF_FAILED')
})

test('可以保存、读取和手动删除纯文字记录', async () => {
  const content = '<script>alert("不会执行")</script>\n手机复制的多行文字'
  const create = await request('/api/clipboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ content }),
  })
  assert.equal(create.response.status, 201)
  assert.equal(create.body.content, content)
  assert.ok(create.body.id)

  const listing = await request('/api/clipboard')
  assert.equal(listing.response.status, 200)
  assert.equal(listing.body.items.length, 1)
  assert.equal(listing.body.items[0].content, content)
  assert.equal(listing.body.limits.maxCharacters, 100_000)

  const files = await request('/api/files')
  assert.deepEqual(files.body.items, [])

  const remove = await request(`/api/clipboard/${create.body.id}`, {
    method: 'DELETE',
    headers: { 'X-CSRF-Token': csrfToken },
  })
  assert.equal(remove.response.status, 200)
  assert.deepEqual((await request('/api/clipboard')).body.items, [])
})

test('拒绝空白和超长文字记录', async () => {
  const blank = await request('/api/clipboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ content: '   \n' }),
  })
  assert.equal(blank.response.status, 400)
  assert.equal(blank.body.code, 'EMPTY_CLIPBOARD_CONTENT')

  const oversized = await request('/api/clipboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ content: 'x'.repeat(100_001) }),
  })
  assert.equal(oversized.response.status, 413)
  assert.equal(oversized.body.code, 'CLIPBOARD_TOO_LARGE')
})

test('可以流式上传、列出和分段下载文件', async () => {
  const upload = await request('/api/upload?path=&name=hello.txt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-CSRF-Token': csrfToken,
    },
    body: Buffer.from('hello world'),
  })
  assert.equal(upload.response.status, 201)
  assert.equal(upload.body.size, 11)

  const listing = await request('/api/files?path=')
  assert.equal(listing.response.status, 200)
  assert.deepEqual(listing.body.items.map((item) => item.name), ['hello.txt'])

  const rangeResponse = await fetch(`${baseUrl}/api/download?path=hello.txt`, {
    headers: { Cookie: cookie, Range: 'bytes=1-4' },
  })
  assert.equal(rangeResponse.status, 206)
  assert.equal(rangeResponse.headers.get('content-range'), 'bytes 1-4/11')
  assert.equal(await rangeResponse.text(), 'ello')
})

test('可以创建文件夹、移动文件并递归手动删除', async () => {
  const create = await request('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ path: '设备文件' }),
  })
  assert.equal(create.response.status, 201)

  const move = await request('/api/files', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ source: 'hello.txt', destination: '设备文件/问候.txt' }),
  })
  assert.equal(move.response.status, 200)

  const listing = await request(`/api/files?path=${encodeURIComponent('设备文件')}`)
  assert.deepEqual(listing.body.items.map((item) => item.name), ['问候.txt'])

  const remove = await request(`/api/files?path=${encodeURIComponent('设备文件')}`, {
    method: 'DELETE',
    headers: { 'X-CSRF-Token': csrfToken },
  })
  assert.equal(remove.response.status, 200)
  const root = await request('/api/files')
  assert.equal(root.body.items.length, 0)
})

test('阻止目录穿越和超出单文件上限', async () => {
  const traversal = await request(`/api/files?path=${encodeURIComponent('../outside')}`)
  assert.equal(traversal.response.status, 400)
  assert.equal(traversal.body.code, 'INVALID_PATH')

  const tooLarge = await request('/api/upload?path=&name=large.bin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-CSRF-Token': csrfToken,
    },
    body: Buffer.alloc(513 * 1024),
  })
  assert.equal(tooLarge.response.status, 413)
  assert.equal(tooLarge.body.code, 'FILE_TOO_LARGE')
})
