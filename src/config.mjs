import { resolve } from 'node:path'

const GIB = 1024 ** 3

function numberFromEnv(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`配置值无效：${value}`)
  }
  return parsed
}

function booleanFromEnv(value, fallback = false) {
  if (value === undefined || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())
}

export function loadConfig(overrides = {}) {
  const env = process.env
  const password = overrides.password ?? env.FILE_RELAY_PASSWORD
  if (typeof password !== 'string' || password.length < 12) {
    throw new Error('必须设置至少 12 位的 FILE_RELAY_PASSWORD')
  }

  const quotaBytes = overrides.quotaBytes ?? Math.floor(numberFromEnv(
    env.FILE_RELAY_QUOTA_GB,
    10,
    { min: 0.1, max: 10_000 },
  ) * GIB)
  const maxFileBytes = overrides.maxFileBytes ?? Math.floor(numberFromEnv(
    env.FILE_RELAY_MAX_FILE_GB,
    5,
    { min: 0.01, max: 10_000 },
  ) * GIB)
  const reserveBytes = overrides.reserveBytes ?? Math.floor(numberFromEnv(
    env.FILE_RELAY_RESERVE_GB,
    5,
    { min: 0, max: 10_000 },
  ) * GIB)

  if (maxFileBytes > quotaBytes) {
    throw new Error('单文件上限不能大于中转目录总配额')
  }

  return {
    password,
    host: overrides.host ?? env.FILE_RELAY_HOST ?? '127.0.0.1',
    port: overrides.port ?? numberFromEnv(env.FILE_RELAY_PORT, 8790, { min: 1, max: 65535 }),
    storageRoot: resolve(overrides.storageRoot ?? env.FILE_RELAY_ROOT ?? 'storage'),
    quotaBytes,
    maxFileBytes,
    reserveBytes,
    sessionTtlMs: overrides.sessionTtlMs ?? numberFromEnv(
      env.FILE_RELAY_SESSION_DAYS,
      7,
      { min: 0.04, max: 90 },
    ) * 24 * 60 * 60 * 1000,
    secureCookie: overrides.secureCookie ?? booleanFromEnv(env.FILE_RELAY_SECURE_COOKIE, false),
    trustProxy: overrides.trustProxy ?? booleanFromEnv(env.FILE_RELAY_TRUST_PROXY, false),
    publicDir: overrides.publicDir ? resolve(overrides.publicDir) : null,
  }
}

