import express from 'express'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { createAuth } from './auth.mjs'
import { ClipboardStore } from './clipboard-store.mjs'
import { FileStore, HttpError } from './file-store.mjs'

const defaultPublicDir = resolve(fileURLToPath(new URL('../public', import.meta.url)))

function jsonRoute(handler) {
  return async (req, res, next) => {
    try {
      const result = await handler(req, res)
      if (!res.headersSent) res.json(result ?? { ok: true })
    } catch (error) {
      next(error)
    }
  }
}

function encodedFilename(name) {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, (character) => (
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  ))
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function parseRange(value, size) {
  if (!value) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match || (!match[1] && !match[2]) || size <= 0) {
    throw new HttpError(416, '请求的文件范围无效', 'INVALID_RANGE')
  }
  let start
  let end
  if (!match[1]) {
    const suffixLength = Number(match[2])
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      throw new HttpError(416, '请求的文件范围无效', 'INVALID_RANGE')
    }
    start = Math.max(0, size - suffixLength)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      throw new HttpError(416, '请求的文件范围无效', 'INVALID_RANGE')
    }
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

export async function createApp(config) {
  const store = await new FileStore({
    root: config.storageRoot,
    quotaBytes: config.quotaBytes,
    maxFileBytes: config.maxFileBytes,
    reserveBytes: config.reserveBytes,
  }).initialize()
  const clipboard = await new ClipboardStore({ root: store.root }).initialize()
  const auth = await createAuth(config)
  const app = express()

  if (config.trustProxy) app.set('trust proxy', 1)
  app.disable('x-powered-by')

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store')
    next()
  })

  const smallJson = express.json({ limit: '24kb', type: 'application/json' })
  const clipboardJson = express.json({ limit: '120kb', type: 'application/json' })

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'personal-file-relay' })
  })

  app.get('/api/session', (req, res) => {
    const session = auth.currentSession(req)
    res.json(session
      ? { authenticated: true, csrfToken: session.csrfToken }
      : { authenticated: false })
  })

  app.post('/api/session', smallJson, jsonRoute(async (req, res) => auth.login(req, res)))
  app.delete(
    '/api/session',
    auth.requireSession,
    auth.requireCsrf,
    jsonRoute(async (req, res) => {
      auth.logout(req, res)
      return { authenticated: false }
    }),
  )

  app.get('/api/files', auth.requireSession, jsonRoute(async (req) => (
    store.list(typeof req.query.path === 'string' ? req.query.path : '')
  )))

  app.get('/api/storage', auth.requireSession, jsonRoute(async () => store.storageStatus()))

  app.get('/api/clipboard', auth.requireSession, jsonRoute(async () => clipboard.list()))

  app.post(
    '/api/clipboard',
    auth.requireSession,
    auth.requireCsrf,
    clipboardJson,
    jsonRoute(async (req, res) => {
      const result = await clipboard.create(req.body?.content)
      res.status(201)
      return result
    }),
  )

  app.delete(
    '/api/clipboard/:id',
    auth.requireSession,
    auth.requireCsrf,
    jsonRoute(async (req) => {
      await clipboard.remove(req.params.id)
      return { ok: true }
    }),
  )

  app.post(
    '/api/upload',
    auth.requireSession,
    auth.requireCsrf,
    jsonRoute(async (req, res) => {
      const result = await store.upload({
        request: req,
        directory: typeof req.query.path === 'string' ? req.query.path : '',
        name: typeof req.query.name === 'string' ? req.query.name : '',
        declaredSize: req.get('content-length'),
      })
      res.status(201)
      return result
    }),
  )

  app.post(
    '/api/folders',
    auth.requireSession,
    auth.requireCsrf,
    smallJson,
    jsonRoute(async (req, res) => {
      const result = await store.createFolder(req.body?.path)
      res.status(201)
      return result
    }),
  )

  app.patch(
    '/api/files',
    auth.requireSession,
    auth.requireCsrf,
    smallJson,
    jsonRoute(async (req) => store.move(req.body?.source, req.body?.destination)),
  )

  app.delete(
    '/api/files',
    auth.requireSession,
    auth.requireCsrf,
    jsonRoute(async (req) => {
      await store.remove(typeof req.query.path === 'string' ? req.query.path : '')
      return { ok: true }
    }),
  )

  app.get('/api/download', auth.requireSession, async (req, res, next) => {
    let download
    try {
      download = await store.download(typeof req.query.path === 'string' ? req.query.path : '')
      const range = parseRange(req.get('range'), download.size)
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', encodedFilename(download.name))
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Last-Modified', download.modifiedAt.toUTCString())
      if (range) {
        res.status(206)
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${download.size}`)
        res.setHeader('Content-Length', range.end - range.start + 1)
      } else {
        res.setHeader('Content-Length', download.size)
      }
      await pipeline(download.createReadStream(range || undefined), res)
    } catch (error) {
      if (error?.code === 'ERR_STREAM_PREMATURE_CLOSE' || error?.code === 'ECONNRESET') return
      if (error?.status === 416 && download) res.setHeader('Content-Range', `bytes */${download.size}`)
      next(error)
    }
  })

  app.use(express.static(config.publicDir || defaultPublicDir, {
    etag: true,
    fallthrough: false,
    index: 'index.html',
    maxAge: config.secureCookie ? '1h' : 0,
  }))

  app.use((error, _req, res, _next) => {
    if (res.headersSent) return
    const status = Number(error?.status) || 500
    if (status >= 500) console.error(error)
    res.status(status).json({
      error: status >= 500 ? '服务器处理请求时发生错误' : error.message,
      code: error.code || 'INTERNAL_ERROR',
    })
  })

  return {
    app,
    store,
    clipboard,
    close: () => auth.close(),
  }
}
