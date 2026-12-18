// Addresses carried by the Dynamic Island, lock screen card and Android ongoing notification. Does not import React Native, so Node tests can run it.
export const PANE_URL = 'couchship://la/pane'
/** Tapping the Dynamic Island, or the blank area of the card or notification: only opens the app and stays on the page it was on (a person looking at a conversation is not taken to the home page) */
export const BACK_URL = 'couchship://la/back'
/** "Open" on the card when only running: go to the "Tasks" page, where all running ones are listed */
export const TASKS_URL = 'couchship://la/tasks'
export function taskUrl(taskQid: string): string {
  return `couchship://la/task?id=${encodeURIComponent(taskQid)}`
}
export type LaTarget = { to: 'back' } | { to: 'pane' } | { to: 'tasks' } | { to: 'task'; id: string }
/** The address carried when the Dynamic Island or a notification is tapped -> which page to go to. Returns null if not recognized. */
export function parseLaUrl(url: string | null | undefined): LaTarget | null {
  if (!url || !url.startsWith('couchship://la/')) return null
  const rest = url.slice('couchship://la/'.length)
  if (rest === 'back' || rest === 'pane' || rest === 'tasks') return { to: rest }
  const m = /^task\?id=([^&]+)$/.exec(rest)
  if (!m) return null
  try {
    return { to: 'task', id: decodeURIComponent(m[1]) }
  } catch {
    return null
  }
}
