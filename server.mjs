import { pathToFileURL } from 'node:url'
import { loadConfig } from './src/config.mjs'
import { createApp } from './src/app.mjs'

export async function startServer(overrides = {}) {
  const config = loadConfig(overrides)
  const service = await createApp(config)
  const server = await new Promise((resolve, reject) => {
    const instance = service.app.listen(config.port, config.host, () => resolve(instance))
    instance.once('error', reject)
  })

  // Mobile uploads can be slow and may legitimately take more than five minutes.
  server.requestTimeout = 0
  server.headersTimeout = 60_000

  const close = async () => {
    service.close()
    await new Promise((resolve) => server.close(resolve))
  }

  return { ...service, server, config, close }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  try {
    const service = await startServer()
    console.log(`私人文件中转站已启动：http://${service.config.host}:${service.config.port}`)
    console.log(`中转目录：${service.store.root}`)
    console.log(`目录配额：${(service.config.quotaBytes / 1024 ** 3).toFixed(1)} GB`)

    const shutdown = async () => {
      await service.close()
      process.exit(0)
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  } catch (error) {
    console.error(`启动失败：${error.message}`)
    process.exitCode = 1
  }
}

