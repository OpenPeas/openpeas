// Counters and histograms in the Prometheus text format (0.0.4) (BE-63). No third-party library: these few types are all that is used.
// Labels may only be a fixed set of names (LABEL_NAMES below); values are guaranteed by the caller to be enums or route templates, never emails, tokens, device ids, IPs or content.
const LABEL_NAMES = new Set(['method', 'route', 'status', 'code', 'reason', 'dependency', 'kind'])

export type Labels = Record<string, string>

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')

function labelText(labels: Labels, extra?: [string, string]): string {
  const parts = Object.keys(labels)
    .sort()
    .map((k) => `${k}="${esc(labels[k])}"`)
  if (extra) parts.push(`${extra[0]}="${esc(extra[1])}"`)
  return parts.length ? `{${parts.join(',')}}` : ''
}

function checkLabels(name: string, labels: Labels): void {
  for (const k of Object.keys(labels)) {
    if (!LABEL_NAMES.has(k)) throw new Error(`metric ${name} uses an unregistered label ${k}`)
  }
}

const keyOf = (labels: Labels) =>
  JSON.stringify(
    Object.keys(labels)
      .sort()
      .map((k) => [k, labels[k]]),
  )

// No constructor parameter properties: Node 24 in the image only strips types and does not understand that syntax
export class Counter {
  private values = new Map<string, { labels: Labels; value: number }>()
  readonly name: string
  readonly help: string
  constructor(name: string, help: string) {
    this.name = name
    this.help = help
  }
  inc(labels: Labels = {}, by = 1): void {
    checkLabels(this.name, labels)
    const k = keyOf(labels)
    const cur = this.values.get(k)
    if (cur) cur.value += by
    else this.values.set(k, { labels, value: by })
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`]
    for (const { labels, value } of this.values.values()) lines.push(`${this.name}${labelText(labels)} ${value}`)
    return lines.join('\n')
  }
}

export class Histogram {
  private values = new Map<string, { labels: Labels; buckets: number[]; sum: number; count: number }>()
  readonly name: string
  readonly help: string
  readonly bounds: number[]
  constructor(name: string, help: string, bounds: number[]) {
    this.name = name
    this.help = help
    this.bounds = bounds
  }
  observe(labels: Labels, v: number): void {
    checkLabels(this.name, labels)
    const k = keyOf(labels)
    let cur = this.values.get(k)
    if (!cur) {
      cur = { labels, buckets: this.bounds.map(() => 0), sum: 0, count: 0 }
      this.values.set(k, cur)
    }
    for (let i = 0; i < this.bounds.length; i++) if (v <= this.bounds[i]) cur.buckets[i]++
    cur.sum += v
    cur.count++
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`]
    for (const { labels, buckets, sum, count } of this.values.values()) {
      this.bounds.forEach((b, i) => {
        lines.push(`${this.name}_bucket${labelText(labels, ['le', String(b)])} ${buckets[i]}`)
      })
      lines.push(`${this.name}_bucket${labelText(labels, ['le', '+Inf'])} ${count}`)
      lines.push(`${this.name}_sum${labelText(labels)} ${sum}`)
      lines.push(`${this.name}_count${labelText(labels)} ${count}`)
    }
    return lines.join('\n')
  }
}

/** Values computed only at scrape time (online computers, whether the database is reachable): one HELP/TYPE per family, several lines below. */
export function gauge(name: string, help: string, samples: { labels?: Labels; value: number }[]): string {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`]
  for (const s of samples) {
    checkLabels(name, s.labels ?? {})
    lines.push(`${name}${labelText(s.labels ?? {})} ${s.value}`)
  }
  return lines.join('\n')
}

export function counterSnapshot(name: string, help: string, samples: { labels?: Labels; value: number }[]): string {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} counter`]
  for (const s of samples) {
    checkLabels(name, s.labels ?? {})
    lines.push(`${name}${labelText(s.labels ?? {})} ${s.value}`)
  }
  return lines.join('\n')
}
