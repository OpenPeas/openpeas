// Fixed data for the pre-publish check (docs/protocol/samples/people/page-check/): read it and fill {{pad}} up
import { readFileSync } from 'node:fs'

export interface PageCase {
  name: string
  title: string
  html: string
  reasons?: string[]
  /** slow.json: whether it should be let through */
  ok?: boolean
  /** Name of the person it was made for (C5c): a name that happens to hit the word list is let through */
  for_name?: string
}
export const CASES_DIR = new URL('../../../docs/protocol/samples/people/page-check/', import.meta.url)
export function pageCases(which: 'pass' | 'reject' | 'slow'): PageCase[] {
  const f = JSON.parse(readFileSync(new URL(`${which}.json`, CASES_DIR), 'utf8')) as {
    cases: (PageCase & { pad?: { char: string; bytes: number } })[]
  }
  return f.cases.map(({ pad, ...c }) => ({
    ...c,
    html: pad ? c.html.replace('{{pad}}', () => pad.char.repeat(Math.ceil(pad.bytes / Buffer.byteLength(pad.char, 'utf8')))) : c.html,
  }))
}
