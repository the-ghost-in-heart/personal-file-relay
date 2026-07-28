import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { HttpError } from './file-store.mjs'

const scrypt = promisify(scryptCallback)
const COOKIE_NAME = 'file_relay_session'

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const index = part.indexOf('=')
    if (index < 0) return ['', '']
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())]
  }).filter(([name]) => name))
}

function sessionCookie(value, { maxAge = 0, secure = false } = {}) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
  ]
  if (maxAge > 0) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`)
  else parts.push('Max-Age=0')
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export async function createAuth({ password, sessionTtlMs, secureCookie }) {
  const passwordSalt = randomBytes(16)
  const expectedKey = await scrypt(password, passwordSalt, 64)
  const sessions = new Map()
  const attempts = new Map()

  function shouldUseSecureCookie(req) {
    return secureCookie || req.secure || req.get('x-forwarded-proto') === 'https'
  }

  async function passwordMatches(candidate) {
    if (typeof candidate !== 'string') return false
    const candidateKey = await scrypt(candidate, passwordSalt, 64)
    return timingSafeEqual(expectedKey, candidateKey)
  }

  function currentSession(req) {
    const id = parseCookies(req.get('cookie'))[COOKIE_NAME]
    if (!id) return null
    const session = sessions.get(id)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      sessions.delete(id)
      return null
    }
    return { id, ...session }
  }

  function requireSession(req, _res, next) {
    const session = currentSession(req)
    if (!session) return next(new HttpError(401, '请先输入访问密码', 'AUTH_REQUIRED'))
    req.fileRelaySession = session
    next()
  }

  function requireCsrf(req, _res, next) {
    if (req.get('x-csrf-token') !== req.fileRelaySession?.csrfToken) {
      return next(new HttpError(403, '安全令牌无效，请刷新页面后重试', 'CSRF_FAILED'))
    }
    next()
  }

  function clientKey(req) {
    return req.ip || req.socket.remoteAddress || 'unknown'
  }

  function loginAllowed(req) {
    const key = clientKey(req)
    const record = attempts.get(key)
    if (!record || record.resetAt <= Date.now()) {
      attempts.delete(key)
      return true
    }
    return record.count < 5
  }

  function recordFailure(req) {
    const key = clientKey(req)
    const current = attempts.get(key)
    if (!current || current.resetAt <= Date.now()) {
      attempts.set(key, { count: 1, resetAt: Date.now() + 15 * 60 * 1000 })
    } else {
      current.count += 1
    }
  }

  async function login(req, res) {
    if (!loginAllowed(req)) throw new HttpError(429, '密码错误次数过多，请 15 分钟后再试', 'LOGIN_RATE_LIMITED')
    if (!(await passwordMatches(req.body?.password))) {
      recordFailure(req)
      throw new HttpError(401, '访问密码错误', 'INVALID_PASSWORD')
    }
    attempts.delete(clientKey(req))
    const id = randomBytes(32).toString('base64url')
    const csrfToken = randomBytes(24).toString('base64url')
    sessions.set(id, { csrfToken, expiresAt: Date.now() + sessionTtlMs })
    res.setHeader('Set-Cookie', sessionCookie(id, {
      maxAge: sessionTtlMs,
      secure: shouldUseSecureCookie(req),
    }))
    return { authenticated: true, csrfToken }
  }

  function logout(req, res) {
    const session = currentSession(req)
    if (session) sessions.delete(session.id)
    res.setHeader('Set-Cookie', sessionCookie('', { secure: shouldUseSecureCookie(req) }))
  }

  const cleanup = setInterval(() => {
    const timestamp = Date.now()
    for (const [id, session] of sessions) {
      if (session.expiresAt <= timestamp) sessions.delete(id)
    }
    for (const [key, attempt] of attempts) {
      if (attempt.resetAt <= timestamp) attempts.delete(key)
    }
  }, 30 * 60 * 1000)
  cleanup.unref()

  return {
    currentSession,
    requireSession,
    requireCsrf,
    login,
    logout,
    close: () => clearInterval(cleanup),
  }
}

