// The dialog in the middle of the screen (the only kind on the whole page; it used to rise from the bottom, and the keyboard covered most of it): the background dims, the corners are round,
// a grey round X button at the top right; when the keyboard comes up it moves up with the visible area (--h, --top are measured by chat.js from visualViewport). Only one at a time.
import { add, el, empty, icon } from './dom.js'
import { t } from './i18n.js'

let now = null
export const closeSheet = () => now?.close()

/**
 * lift: true = the conversation behind moves up by the height of the panel (when logging in or setting a name).
 * close: false = no X, and tapping outside does not dismiss it ("What's your name?" cannot be skipped).
 * The returned set(title, content, {back}) replaces what is inside, so the panel need not close and reopen.
 */
export function openSheet({ close = true, lift = false, onClose } = {}) {
  now?.close(true)
  const before = document.activeElement
  const title = el('h2', { id: 'sheet-title', tabindex: '-1' })
  const head = el('div.head', {}, title)
  const inner = el('div.inner', {})
  const box = el('div.sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' }, el('div.bar', { 'aria-hidden': 'true' }), head, inner)
  const back = el('div.shade', {}, box)
  const app = document.getElementById('app')
  const me = {
    el: box,
    set(text, content, { back: goBack } = {}) {
      empty(
        head,
        goBack ? el('button.round.backbtn', { 'aria-label': t('back'), onclick: goBack }, icon('back')) : null,
        title,
        close ? el('button.round.x', { 'aria-label': t('close'), onclick: () => me.close() }, icon('close')) : null,
      )
      title.textContent = text
      empty(inner)
      add(inner, content)
      const first = inner.querySelector('input:not([type=file]):not([type=checkbox]), textarea')
      ;(first ?? title).focus({ preventScroll: true })
    },
    close(quiet) {
      if (now !== me) return
      now = null
      document.removeEventListener('keydown', key, true)
      back.remove()
      size.disconnect()
      app.style.removeProperty('--lift')
      app.inert = false
      before?.focus?.({ preventScroll: true })
      if (!quiet) onClose?.()
    },
  }
  const key = (e) => {
    if (e.key === 'Escape' && close) return me.close()
    // The page behind cannot be tapped or tabbed into: inert handles it, old browsers lack it, so Tab would cycle inside the panel
    if (e.key !== 'Tab') return
    const can = [...box.querySelectorAll('a[href], button:not(:disabled), input:not([type=file]), textarea')].filter((n) => n.offsetParent !== null)
    const [a, z] = [can[0], can[can.length - 1]]
    if (!a) return
    const here = document.activeElement
    if (!box.contains(here) || (e.shiftKey ? here === a || here === title : here === z)) {
      e.preventDefault()
      ;(e.shiftKey ? z : a).focus()
    }
  }
  back.addEventListener('click', (e) => {
    if (e.target === back && close) me.close()
  })
  document.addEventListener('keydown', key, true)
  now = me
  app.inert = true
  document.body.append(back)
  // The centered dialog does not cover the bottom of the conversation, so the conversation behind need not move up any more (lift is kept but unused)
  const size = new ResizeObserver(() => {})
  void lift
  return me
}

/** A box to fill in text */
export function field(label, props, extra) {
  const input = el('input', { type: 'text', ...props })
  const n = el('label.field', {}, label ? el('span.cap', {}, label) : null, el('span.box', {}, input, extra ?? null))
  return { el: n, input }
}

/** Single choice, write your own, report: shared by a line in the chat and a made page (web-made-page.md 3.1) */
export function reportForm({ sub, quote, recent, send, done }) {
  let picked = null
  // Bring the last few lines along: unticked by default, and it says clearly that ticking lets us see them
  let attach = false
  const more = recent
    ? el(
        'button.opt.check.recent',
        {
          role: 'checkbox',
          'aria-checked': 'false',
          onclick: () => {
            attach = !attach
            more.setAttribute('aria-checked', String(attach))
            more.firstChild.replaceWith(icon(attach ? 'boxOn' : 'box'))
          },
        },
        icon('box'),
        el('span.name', {}, t('report.recent', { n: recent }), el('span.desc', {}, t('report.recentSub', { n: recent }))),
      )
    : null
  const write = el('textarea.write', { rows: 3, maxlength: 500, placeholder: t('report.write'), 'aria-label': t('report.write'), oninput: () => sync() })
  write.hidden = true
  const err = el('p.err', { role: 'alert' })
  const go = el('button.btn.hot.wide', { disabled: true, onclick: submit }, t('report.send'))
  const sync = () => {
    go.disabled = !picked || (picked === 'other' && !write.value.trim())
  }
  const opts = ['inappropriate', 'impersonation', 'scam', 'other'].map((k) => {
    const b = el('button.opt.t3.check', { role: 'radio', 'aria-checked': 'false' }, icon('dot'), el('span.name', {}, t(`report.${k}`)))
    b.addEventListener('click', () => {
      picked = k
      for (const [i, o] of opts.entries()) {
        const yes = ['inappropriate', 'impersonation', 'scam', 'other'][i] === k
        o.setAttribute('aria-checked', String(yes))
        o.classList.toggle('t2', yes)
        o.classList.toggle('t3', !yes)
        o.firstChild.replaceWith(icon(yes ? 'dotOn' : 'dot'))
      }
      write.hidden = k !== 'other'
      if (k === 'other') write.focus()
      sync()
    })
    return b
  })
  async function submit() {
    go.disabled = true
    err.textContent = ''
    try {
      await send({ reason: picked, ...(write.value.trim() && picked === 'other' ? { note: write.value.trim() } : {}), ...(attach ? { recent: true } : {}) })
      done()
    } catch (e) {
      err.textContent = t(e.code === 'rate_limited' ? 'report.day' : 'report.failed')
      sync()
    }
  }
  return [
    el('p.sub', {}, sub),
    quote ? el('blockquote', {}, quote) : null,
    el('div.opts', { role: 'radiogroup', 'aria-label': t('report.page') }, ...opts),
    write,
    more,
    err,
    go,
  ]
}
export const reportSent = (ok) => [el('p.sub.sent', {}, t('report.sent')), el('button.btn.gray.wide', { onclick: ok }, t('report.ok'))]
