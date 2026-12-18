// Page-check worker thread (started by page-check-pool.ts): receives a page, checks it, posts the problems back. Pure computation, no database or network.
import { parentPort } from 'node:worker_threads'
import { checkPage } from './page-check.ts'

parentPort!.on('message', (m: { title: string; html: string; name?: string }) => parentPort!.postMessage(checkPage(m.title, m.html, false, m.name)))
// Ready: the clock for each page starts only from here
parentPort!.postMessage('ready')
