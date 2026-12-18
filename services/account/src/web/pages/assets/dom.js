// Small helpers for drawing the page. Text written by the other side and the clone always goes through text nodes here (createTextNode); nowhere on the page is a string parsed as HTML.
const SVG = 'http://www.w3.org/2000/svg'

/** Create an element: el('p.note', {onclick}, 'text', another element). The class goes after the tag joined with dots. */
export function el(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.')
  const n = document.createElement(name)
  if (classes.length) n.className = classes.join(' ')
  if (name === 'button' && !props?.type) n.type = 'button'
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else if (k === 'value') n.value = v
    else n.setAttribute(k, v === true ? '' : String(v))
  }
  add(n, kids)
  return n
}
export function add(n, kids) {
  for (const k of [kids].flat(4)) {
    if (k === null || k === undefined || k === false || k === '') continue
    n.append(typeof k === 'object' ? k : document.createTextNode(String(k)))
  }
  return n
}
export const empty = (n, ...kids) => {
  n.replaceChildren()
  return add(n, kids)
}

/** Only https is accepted; anything else (javascript:, data:, http:) returns null. */
export function httpsUrl(v) {
  if (typeof v !== 'string') return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}
/** Outbound links: new window, no referrer, and no handle left for the other site to touch this page. If the address is not https only the text remains. */
export function link(tag, url, ...kids) {
  const href = httpsUrl(url)
  return href ? el(`a${tag}`, { href, target: '_blank', rel: 'noopener noreferrer' }, ...kids) : el(`span${tag}`, {}, ...kids)
}
/** https URLs in a text become clickable, the rest stays as is. Punctuation right after a URL is not part of it. */
export function withLinks(text) {
  const out = []
  let at = 0
  for (const m of text.matchAll(/https:\/\/[^\s<>"'，。；！？、（）《》「」【】]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]}]+$/, '')
    if (!httpsUrl(url)) continue
    out.push(text.slice(at, m.index), link('', url, url))
    at = m.index + url.length
  }
  out.push(text.slice(at))
  return out
}

// Icons: only the shapes hard-coded here. [tag, attributes...]
const S = { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }
const ICONS = {
  send: [16, 18, '0 0 16 18', [['path', { d: 'M8 16V2M2 8l6-6 6 6', stroke: 'currentColor', 'stroke-width': 2.2, ...S }]]],
  close: [12, 12, '0 0 12 12', [['path', { d: 'M1.5 1.5l9 9M10.5 1.5l-9 9', stroke: 'currentColor', 'stroke-width': 2, ...S }]]],
  back: [11, 18, '0 0 11 18', [['path', { d: 'M9 2L2 9l7 7', stroke: 'currentColor', 'stroke-width': 2.2, ...S }]]],
  plus: [18, 18, '0 0 18 18', [['path', { d: 'M9 2v14M2 9h14', stroke: 'currentColor', 'stroke-width': 2, ...S }]]],
  pencil: [19, 19, '0 0 20 20', [['path', { d: 'M9 3H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4M14.5 2.5l3 3L10 13H7v-3z', stroke: 'currentColor', 'stroke-width': 1.6, ...S }]]],
  box: [21, 21, '0 0 21 21', [['rect', { x: 1.75, y: 1.75, width: 17.5, height: 17.5, rx: 4.5, stroke: '#6E6B65', 'stroke-width': 1.5, fill: 'none' }]]],
  boxOn: [21, 21, '0 0 21 21', [['rect', { x: 1, y: 1, width: 19, height: 19, rx: 5, fill: '#B4530C' }], ['path', { d: 'M5.5 10.8l3.2 3 6.6-7', stroke: '#fff', 'stroke-width': 2, ...S }]]],
  dot: [21, 21, '0 0 21 21', [['circle', { cx: 10.5, cy: 10.5, r: 8.8, stroke: '#6E6B65', 'stroke-width': 1.5, fill: 'none' }]]],
  dotOn: [21, 21, '0 0 21 21', [['circle', { cx: 10.5, cy: 10.5, r: 9.5, fill: '#B4530C' }], ['path', { d: 'M6 10.8l3 2.9 6-6.4', stroke: '#fff', 'stroke-width': 2, ...S }]]],
  done: [16, 16, '0 0 16 16', [['path', { d: 'M3 8.5l3.2 3L13 4.5', stroke: '#6E6B65', 'stroke-width': 2, ...S }]]],
  todo: [16, 16, '0 0 16 16', [['circle', { cx: 8, cy: 8, r: 6, stroke: '#D9D4CC', 'stroke-width': 1.6, fill: 'none' }]]],
  spin: [16, 16, '0 0 16 16', [['circle', { cx: 8, cy: 8, r: 6, stroke: '#E6E0D6', 'stroke-width': 2, fill: 'none' }], ['path', { d: 'M8 2a6 6 0 0 1 6 6', stroke: 'currentColor', 'stroke-width': 2, ...S }]]],
  tailL: [8, 16, '0 0 8 16', [['path', { d: 'M8 0Q8 6 0 8 8 10 8 16Z', fill: '#FFFFFF' }]]],
  tailR: [8, 16, '0 0 8 16', [['path', { d: 'M0 0Q0 6 8 8 0 10 0 16Z', fill: '#FFE9D2' }]]],
  person: [40, 40, '0 0 40 40', [['circle', { cx: 20, cy: 16, r: 7, fill: '#B9B3A8' }], ['path', { d: 'M6 38c1.5-8 7.2-12 14-12s12.5 4 14 12Z', fill: '#B9B3A8' }]]],
  file: [30, 36, '0 0 30 36', [['path', { d: 'M4 1.5h14L28.5 12v20.5a2.5 2.5 0 0 1-2.5 2.5H4A2.5 2.5 0 0 1 1.5 32.5V4A2.5 2.5 0 0 1 4 1.5z', fill: '#F4F2EE', stroke: '#B9B3A8', 'stroke-width': 1.5 }], ['path', { d: 'M18 1.5V12h10.5', stroke: '#B9B3A8', 'stroke-width': 1.5, ...S }]]],
  apple: [16, 19, '0 0 170 200', [['path', { fill: 'currentColor', d: 'M150.4 155.6c-2.7 6.3-5.9 12.1-9.7 17.4-5.1 7.3-9.3 12.3-12.5 15.1-5 4.6-10.4 6.9-16.1 7.1-4.1 0-9.1-1.2-14.9-3.6-5.8-2.4-11.1-3.6-16-3.6-5.1 0-10.6 1.2-16.5 3.6-5.9 2.4-10.7 3.6-14.3 3.8-5.5.2-11-2.2-16.5-7.3-3.5-3.1-7.9-8.3-13.2-15.8-5.7-8-10.3-17.2-14-27.7C2.8 133.3.9 122.3.9 111.7c0-12.2 2.6-22.7 7.9-31.5 4.2-7.1 9.7-12.7 16.7-16.9 7-4.2 14.5-6.3 22.6-6.4 4.4 0 10.2 1.4 17.4 4.1 7.2 2.7 11.8 4.1 13.8 4.1 1.5 0 6.6-1.6 15.3-4.8 8.2-3 15.1-4.2 20.8-3.7 15.4 1.2 26.9 7.3 34.6 18.2-13.7 8.3-20.5 20-20.4 35 .1 11.7 4.4 21.4 12.7 29.1 3.8 3.6 8 6.4 12.7 8.3-1 3-2.1 5.8-3.2 8.6zM119 7.3c0 9.2-3.4 17.7-10 25.6-8 9.4-17.7 14.8-28.2 14-.1-1.1-.2-2.3-.2-3.5 0-8.8 3.8-18.2 10.6-25.9 3.4-3.9 7.7-7.1 12.9-9.7 5.2-2.5 10.1-3.9 14.7-4.2.1 1.2.2 2.5.2 3.7z' }]]],
  google: [20, 20, '0 0 48 48', [['path', { fill: '#EA4335', d: 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z' }], ['path', { fill: '#4285F4', d: 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z' }], ['path', { fill: '#FBBC05', d: 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z' }], ['path', { fill: '#34A853', d: 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z' }]]],
}
function shape(tag, attrs) {
  const n = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v))
  return n
}
export function icon(name, cls) {
  const [w, h, viewBox, parts] = ICONS[name]
  const s = shape('svg', { width: w, height: h, viewBox, 'aria-hidden': 'true', ...(cls ? { class: cls } : {}) })
  for (const [tag, attrs] of parts) s.append(shape(tag, attrs))
  return s
}
/** App icon (drawn like assets/icon/pocketpane-icon.svg) */
export function appIcon(size) {
  const s = shape('svg', { width: size, height: size, viewBox: '0 0 120 120', 'aria-hidden': 'true', class: 'appicon' })
  const defs = shape('defs', {})
  const grad = (id, x2, from, to) => {
    const g = shape('linearGradient', { id, x1: 0, y1: 0, x2, y2: 1 })
    g.append(shape('stop', { offset: 0, 'stop-color': from }), shape('stop', { offset: 1, 'stop-color': to }))
    return g
  }
  const clip = shape('clipPath', { id: 'icR' })
  clip.append(shape('rect', { width: 120, height: 120, rx: 27 }))
  defs.append(clip, grad('icBar', 0, '#FFB266', '#F59A45'), grad('icTick', 1, '#EE7E22', '#D9640F'))
  const g = shape('g', { 'clip-path': 'url(#icR)' })
  g.append(
    shape('rect', { width: 120, height: 120, fill: '#FFFFFF' }),
    shape('rect', { width: 120, height: 34, fill: 'url(#icBar)' }),
    shape('circle', { cx: 22, cy: 17, r: 6, fill: '#FF5F57' }),
    shape('circle', { cx: 40, cy: 17, r: 6, fill: '#FEBC2E' }),
    shape('circle', { cx: 58, cy: 17, r: 6, fill: '#28C840' }),
    shape('path', { d: 'M34 74l18 17 35-37', stroke: 'url(#icTick)', 'stroke-width': 13, ...S }),
  )
  s.append(defs, g, shape('rect', { x: 0.5, y: 0.5, width: 119, height: 119, rx: 26.5, fill: 'none', stroke: 'rgba(0,0,0,.10)' }))
  return s
}

/** The first character of a name (two-code-point things such as emoji count as one) */
export const initial = (name) => [...(name ?? '').trim()][0]?.toUpperCase() ?? ''
/** Round avatar: a photo if there is one, otherwise the first character of the name (dark blue on light blue, one color across the product); if the photo cannot be fetched fall back to the first character. */
export function avatar(size, name, photo, label) {
  const box = el(`span.av.av${size}`, label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' })
  const letter = () => empty(box, initial(name) || icon('person'))
  if (!photo) letter()
  else box.append(el('img', { src: photo, alt: '', onerror: letter }))
  return box
}
export function stranger(size) {
  return el(`span.av.av${size}.who`, { 'aria-hidden': 'true' }, icon('person'))
}
