import { randomBytes } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
} from 'node:fs'
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const CLIPBOARD_SYSTEM_DIRECTORY = '.relay-system'

export class HttpError extends Error {
  constructor(status, message, code = 'REQUEST_FAILED') {
    super(message)
    this.status = status
    this.code = code
  }
}

function isMissing(error) {
  return error?.code === 'ENOENT'
}

function isSubpath(root, target) {
  const value = relative(root, target)
  return value === '' || (!value.startsWith(`..${sep}`) && value !== '..' && !isAbsolute(value))
}

function pathForClient(root, absolutePath) {
  return relative(root, absolutePath).split(sep).join('/')
}

function interruptedUploadName(name) {
  return name.startsWith('.relay-upload-') || name.startsWith('.relay-replaced-')
}

function hiddenInternalName(name) {
  return interruptedUploadName(name) || name === CLIPBOARD_SYSTEM_DIRECTORY
}

export class FileStore {
  constructor({ root, quotaBytes, maxFileBytes, reserveBytes }) {
    this.requestedRoot = resolve(root)
    this.root = this.requestedRoot
    this.quotaBytes = quotaBytes
    this.maxFileBytes = maxFileBytes
    this.reserveBytes = reserveBytes
  }

  async initialize() {
    await mkdir(this.requestedRoot, { recursive: true })
    this.root = await realpath(this.requestedRoot)
    await this.cleanupInterruptedUploads()
    return this
  }

  async cleanupInterruptedUploads() {
    const pending = [this.root]
    while (pending.length) {
      const current = pending.pop()
      const entries = await readdir(current, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        const target = resolve(current, entry.name)
        if (interruptedUploadName(entry.name)) {
          await rm(target, { recursive: entry.isDirectory(), force: true })
        } else if (entry.name === CLIPBOARD_SYSTEM_DIRECTORY) {
          continue
        } else if (entry.isDirectory()) {
          pending.push(target)
        }
      }
    }
  }

  normalizeRelativePath(input, { allowRoot = true } = {}) {
    if (typeof input !== 'string') throw new HttpError(400, '路径格式无效', 'INVALID_PATH')
    const value = input.trim()
    if (!value) {
      if (allowRoot) return ''
      throw new HttpError(400, '不能操作根目录', 'ROOT_NOT_ALLOWED')
    }
    if (value.includes('\0') || value.includes('\\') || value.startsWith('/')) {
      throw new HttpError(400, '路径格式无效', 'INVALID_PATH')
    }
    const parts = value.split('/')
    if (parts.some((part) => (
      !part
      || part === '.'
      || part === '..'
      || part.length > 255
      || /[\u0000-\u001f]/u.test(part)
      || hiddenInternalName(part)
    ))) {
      throw new HttpError(400, '路径格式无效', 'INVALID_PATH')
    }
    return parts.join('/')
  }

  normalizeName(input) {
    if (typeof input !== 'string') throw new HttpError(400, '名称格式无效', 'INVALID_NAME')
    const value = input.trim()
    if (!value || value === '.' || value === '..' || value.length > 255) {
      throw new HttpError(400, '名称必须为 1 到 255 个字符', 'INVALID_NAME')
    }
    if (/[\\/\0\u0000-\u001f]/u.test(value) || hiddenInternalName(value)) {
      throw new HttpError(400, '名称包含不允许的字符', 'INVALID_NAME')
    }
    return value
  }

  absolutePath(relativePath, options) {
    const normalized = this.normalizeRelativePath(relativePath, options)
    const target = normalized ? resolve(this.root, ...normalized.split('/')) : this.root
    if (!isSubpath(this.root, target)) throw new HttpError(400, '路径超出中转目录', 'PATH_ESCAPE')
    return target
  }

  async assertComponentsSafe(target, { allowMissingLeaf = false } = {}) {
    if (!isSubpath(this.root, target)) throw new HttpError(400, '路径超出中转目录', 'PATH_ESCAPE')
    const value = relative(this.root, target)
    if (!value) return
    const parts = value.split(sep)
    let current = this.root
    for (let index = 0; index < parts.length; index += 1) {
      current = resolve(current, parts[index])
      try {
        const info = await lstat(current)
        if (info.isSymbolicLink()) {
          throw new HttpError(400, '不允许通过符号链接访问文件', 'SYMLINK_BLOCKED')
        }
      } catch (error) {
        if (isMissing(error) && allowMissingLeaf && index === parts.length - 1) return
        if (isMissing(error)) throw new HttpError(404, '文件或文件夹不存在', 'NOT_FOUND')
        throw error
      }
    }
  }

  async existing(relativePath, { allowRoot = true } = {}) {
    const target = this.absolutePath(relativePath, { allowRoot })
    await this.assertComponentsSafe(target)
    const info = await lstat(target)
    return { target, info, relativePath: pathForClient(this.root, target) }
  }

  async availableTarget(directory, name) {
    const parent = await this.existing(directory)
    if (!parent.info.isDirectory()) throw new HttpError(400, '目标位置不是文件夹', 'NOT_A_DIRECTORY')
    const safeName = this.normalizeName(name)
    const target = resolve(parent.target, safeName)
    if (!isSubpath(this.root, target)) throw new HttpError(400, '路径超出中转目录', 'PATH_ESCAPE')
    try {
      await lstat(target)
      throw new HttpError(409, '同名文件或文件夹已经存在', 'ALREADY_EXISTS')
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    return { parent: parent.target, target, name: safeName }
  }

  async list(relativePath = '') {
    const directory = await this.existing(relativePath)
    if (!directory.info.isDirectory()) throw new HttpError(400, '目标不是文件夹', 'NOT_A_DIRECTORY')
    const entries = await readdir(directory.target, { withFileTypes: true })
    const items = []
    for (const entry of entries) {
      if (entry.isSymbolicLink() || hiddenInternalName(entry.name)) continue
      const target = resolve(directory.target, entry.name)
      const info = await lstat(target)
      if (!info.isDirectory() && !info.isFile()) continue
      items.push({
        name: entry.name,
        path: pathForClient(this.root, target),
        type: info.isDirectory() ? 'directory' : 'file',
        size: info.isFile() ? info.size : null,
        modifiedAt: info.mtime.toISOString(),
      })
    }
    items.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
    })
    return {
      path: directory.relativePath,
      parentPath: directory.relativePath.includes('/')
        ? directory.relativePath.slice(0, directory.relativePath.lastIndexOf('/'))
        : '',
      items,
    }
  }

  async usedBytes() {
    let total = 0
    const pending = [this.root]
    while (pending.length) {
      const current = pending.pop()
      const entries = await readdir(current, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink() || hiddenInternalName(entry.name)) continue
        const target = resolve(current, entry.name)
        if (entry.isDirectory()) pending.push(target)
        else if (entry.isFile()) total += (await lstat(target)).size
      }
    }
    return total
  }

  async storageStatus() {
    const [usedBytes, filesystem] = await Promise.all([
      this.usedBytes(),
      statfs(this.root, { bigint: true }),
    ])
    const filesystemFreeBytes = Number(filesystem.bavail * filesystem.bsize)
    return {
      usedBytes,
      quotaBytes: this.quotaBytes,
      maxFileBytes: this.maxFileBytes,
      filesystemFreeBytes,
      reserveBytes: this.reserveBytes,
      writableBytes: Math.max(0, Math.min(
        this.quotaBytes - usedBytes,
        filesystemFreeBytes - this.reserveBytes,
      )),
    }
  }

  async upload({ request, directory, name, declaredSize }) {
    const { target, parent } = await this.availableTarget(directory, name)
    const storage = await this.storageStatus()
    const statedSize = Number(declaredSize)
    if (Number.isFinite(statedSize) && statedSize >= 0) {
      if (statedSize > this.maxFileBytes) throw new HttpError(413, '文件超过单文件大小限制', 'FILE_TOO_LARGE')
      if (statedSize > storage.writableBytes) throw new HttpError(413, '中转目录空间不足', 'STORAGE_FULL')
    }

    const allowedBytes = Math.max(0, Math.min(this.maxFileBytes, storage.writableBytes))
    if (allowedBytes === 0) throw new HttpError(413, '中转目录空间不足', 'STORAGE_FULL')
    const temporary = resolve(parent, `.relay-upload-${randomBytes(12).toString('hex')}`)
    let receivedBytes = 0
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length
        if (receivedBytes > allowedBytes) {
          callback(new HttpError(413, '文件超过大小限制或中转目录空间不足', 'UPLOAD_LIMIT_EXCEEDED'))
          return
        }
        callback(null, chunk)
      },
    })

    try {
      await pipeline(
        request,
        limiter,
        createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
      )
      await rename(temporary, target)
      return {
        name: basename(target),
        path: pathForClient(this.root, target),
        size: receivedBytes,
      }
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }

  async createFolder(relativePath) {
    const normalized = this.normalizeRelativePath(relativePath, { allowRoot: false })
    const target = this.absolutePath(normalized, { allowRoot: false })
    const parent = dirname(target)
    await this.assertComponentsSafe(parent)
    try {
      await mkdir(target)
    } catch (error) {
      if (error?.code === 'EEXIST') throw new HttpError(409, '同名文件或文件夹已经存在', 'ALREADY_EXISTS')
      throw error
    }
    return { path: normalized, name: basename(target) }
  }

  async move(sourcePath, destinationPath) {
    const source = await this.existing(sourcePath, { allowRoot: false })
    const normalizedDestination = this.normalizeRelativePath(destinationPath, { allowRoot: false })
    const destination = this.absolutePath(normalizedDestination, { allowRoot: false })
    await this.assertComponentsSafe(dirname(destination))
    if (destination.startsWith(`${source.target}${sep}`)) {
      throw new HttpError(400, '不能把文件夹移动到自身内部', 'INVALID_DESTINATION')
    }
    try {
      await lstat(destination)
      throw new HttpError(409, '目标位置已经存在同名项目', 'ALREADY_EXISTS')
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    await rename(source.target, destination)
    return { path: normalizedDestination, name: basename(destination) }
  }

  async remove(relativePath) {
    const item = await this.existing(relativePath, { allowRoot: false })
    await rm(item.target, { recursive: item.info.isDirectory(), force: false })
  }

  async download(relativePath) {
    const item = await this.existing(relativePath, { allowRoot: false })
    if (!item.info.isFile()) throw new HttpError(400, '只能下载文件', 'NOT_A_FILE')
    return {
      path: item.target,
      name: basename(item.target),
      size: item.info.size,
      modifiedAt: item.info.mtime,
      createReadStream: (options) => createReadStream(item.target, options),
    }
  }
}
