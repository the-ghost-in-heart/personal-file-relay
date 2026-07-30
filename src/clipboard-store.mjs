import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { CLIPBOARD_SYSTEM_DIRECTORY, HttpError } from './file-store.mjs'

export const MAX_CLIPBOARD_ENTRIES = 200
export const MAX_CLIPBOARD_CHARACTERS = 100_000

export class ClipboardStore {
  constructor({ root }) {
    this.directory = resolve(root, CLIPBOARD_SYSTEM_DIRECTORY)
    this.dataPath = resolve(this.directory, 'clipboard.json')
    this.entries = []
    this.queue = Promise.resolve()
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    try {
      const parsed = JSON.parse(await readFile(this.dataPath, 'utf8'))
      if (!Array.isArray(parsed)) throw new Error('文字中转数据格式无效')
      this.entries = parsed.filter((entry) => (
        entry
        && typeof entry.id === 'string'
        && typeof entry.content === 'string'
        && typeof entry.createdAt === 'string'
      )).slice(0, MAX_CLIPBOARD_ENTRIES)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`无法读取文字中转数据：${error.message}`)
    }
    return this
  }

  enqueue(task) {
    const operation = this.queue.then(task, task)
    this.queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  async persist() {
    const temporaryPath = resolve(this.directory, `.clipboard-${randomUUID()}.tmp`)
    await writeFile(temporaryPath, `${JSON.stringify(this.entries, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    try {
      await rename(temporaryPath, this.dataPath)
    } catch (error) {
      if (!['EEXIST', 'EPERM'].includes(error?.code)) {
        await rm(temporaryPath, { force: true }).catch(() => {})
        throw error
      }
      await rm(this.dataPath, { force: true })
      await rename(temporaryPath, this.dataPath)
    }
  }

  list() {
    return {
      items: this.entries.map((entry) => ({ ...entry })),
      limits: {
        maxEntries: MAX_CLIPBOARD_ENTRIES,
        maxCharacters: MAX_CLIPBOARD_CHARACTERS,
      },
    }
  }

  create(content) {
    return this.enqueue(async () => {
      if (typeof content !== 'string' || !content.trim()) {
        throw new HttpError(400, '请输入需要中转的文字', 'EMPTY_CLIPBOARD_CONTENT')
      }
      if (content.length > MAX_CLIPBOARD_CHARACTERS) {
        throw new HttpError(413, `单条文字不能超过 ${MAX_CLIPBOARD_CHARACTERS.toLocaleString()} 个字符`, 'CLIPBOARD_TOO_LARGE')
      }
      if (this.entries.length >= MAX_CLIPBOARD_ENTRIES) {
        throw new HttpError(409, `文字中转最多保存 ${MAX_CLIPBOARD_ENTRIES} 条，请先手动删除旧记录`, 'CLIPBOARD_FULL')
      }
      const entry = {
        id: randomUUID(),
        content,
        createdAt: new Date().toISOString(),
      }
      this.entries.unshift(entry)
      try {
        await this.persist()
      } catch (error) {
        this.entries.shift()
        throw error
      }
      return { ...entry }
    })
  }

  remove(id) {
    return this.enqueue(async () => {
      const index = this.entries.findIndex((entry) => entry.id === id)
      if (index < 0) throw new HttpError(404, '文字记录不存在', 'CLIPBOARD_NOT_FOUND')
      const [removed] = this.entries.splice(index, 1)
      try {
        await this.persist()
      } catch (error) {
        this.entries.splice(index, 0, removed)
        throw error
      }
    })
  }
}
