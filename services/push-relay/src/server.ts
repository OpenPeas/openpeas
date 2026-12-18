// Startup entry: read environment variables and listen on the port.
import { buildRelayApp } from './app.ts'
import { configFromEnv } from './config.ts'

const config = configFromEnv()
const app = await buildRelayApp({ config })
const port = Number(process.env.PORT ?? 8090)
const host = process.env.HOST ?? '127.0.0.1'
await app.listen({ port, host })
