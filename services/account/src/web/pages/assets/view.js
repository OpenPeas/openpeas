// Draw the rows that rows.js laid out. act is what to do on tap (given by chat.js).
import { appIcon, avatar, el, httpsUrl, icon, link, stranger, withLinks } from './dom.js'
import { bytes, day, lang, t } from './i18n.js'

/** The colon also follows the language */
const colon = /^(zh|ja)/.test(lang) ? '：' : ': '
const IMAGE = /^image\/(png|jpeg|gif|webp)$/

export function makeView(s, act) {
  const owner = () => s.card.display_name
  const V = () => ({ owner: owner() })
  const ownerPhoto = () => httpsOrPath(s.card.avatar_url)
  const ownerAv = (size) => avatar(size, owner(), ownerPhoto())
  const myAv = (size, strange) => (strange || !s.me?.display_name ? stranger(size) : avatar(size, s.me.display_name, httpsOrPath(s.me.avatar_url)))

  const left = (r, ...body) =>
    el(
      'div.row.left',
      {},
      ownerAv(40),
      el('div.body', {}, r.label ? el('p.who', {}, r.from === 'owner' ? owner() : t('clone.of', V())) : null, ...(r.seq && r.type !== 'say' ? [reportable(r, body, wordsOf(r))] : body)),
    )

  /** Under every line the clone says and every card it shows is "report this": on a computer it only appears on mouse hover, on a phone only on long press (the styles handle that) */
  function reportable(r, body, words) {
    const again = r.reported
      ? el('p.tiny.reported', {}, t('report.done'))
      : el('button.tiny.report', { onclick: () => act.report(r.seq, words) }, t('report.this'))
    const box = el('div.can-report', {}, ...body, r.sources?.length ? el('p.tiny', {}, t('src', { names: r.sources.join(t('sep')) })) : null, again)
    let timer = 0
    const stop = () => clearTimeout(timer)
    box.addEventListener('touchstart', () => {
      stop()
      timer = setTimeout(() => {
        box.classList.add('show')
        again.scrollIntoView({ block: 'nearest' })
      }, 450)
    }, { passive: true })
    for (const e of ['touchend', 'touchmove', 'touchcancel']) box.addEventListener(e, stop, { passive: true })
    return box
  }
  const wordsOf = (r) => {
    const c = r.card ?? r
    return [c.question, c.title, c.one_line, ...(c.items ?? []), ...(c.rows ?? []).map((x) => `${x.label}${colon}${x.text}`), c.who, c.about, c.want, c.total, c.note, r.file?.name].filter((x) => typeof x === 'string').join('\n')
  }
  const right = (r, ...body) => el(`div.row.right${r.out ? '.unsent' : ''}`, {}, el('div.body', {}, ...body), myAv(40, r.stranger))

  function bubble(r) {
    const text = r.key ? t(r.key, V()) : r.text
    const b = el('div.bubble', {}, icon('tailL', 'tail'), ...withLinks(text))
    return r.seq ? [reportable(r, [b], text)] : [b]
  }

  const fileCard = (f, mine, under, get) =>
    el(
      'div.card.filecard',
      {},
      icon('file'),
      el('div.grow', {}, el('p.name', {}, f.name), el('p.small', {}, under ?? bytes(f.size))),
      get ? el('button.btn.soft.small-btn', { onclick: (e) => act.download(f, e.currentTarget) }, t('file.get')) : null,
    )

  /**
   * Images must be fetched with the login, and only then have an address. If it cannot be fetched a "tap to fetch again" button goes in the same place, the image is not removed.
   * as: images swapped within the same card (half-finished pictures) share one name; the old one stays until the new one is fetched, so there is no flicker.
   */
  function picture(f, cls, alt, as) {
    const box = el(`div.pic.${cls}`)
    const show = (u) => {
      if (as) lastShown.set(as, u)
      box.replaceChildren(el('img', { src: u, alt, onload: act.settled }))
    }
    const load = () =>
      act.picture(f).then(show, () => {
        if (as && lastShown.has(as)) return
        box.replaceChildren(el('button.plain', { onclick: () => { box.replaceChildren(); load() } }, t('pic.again')))
      })
    if (as && lastShown.has(as)) show(lastShown.get(as))
    load()
    return box
  }
  const lastShown = new Map()

  function ask(r) {
    const card = el('div.card.ask', {}, el('div.q', {}, el('p.question', {}, r.question), r.multi ? el('p.small', {}, t('pick.multi')) : null))
    const own = (key, ic) => el('button.opt.t3.own', { onclick: () => act.write('say.own') }, icon(ic), el('span.name', {}, t(key)))
    if (!r.multi) {
      r.options.forEach((o, i) => {
        // Quiz me does not mark which one is recommended, otherwise it would give away the answer
        const tier = i === 0 && !r.quiz ? 't1' : 't2'
        card.append(
          el(`button.opt.${tier}`, { onclick: () => act.say(o.label) }, el('span.name', {}, o.label), o.note ? el('span.desc', {}, o.note) : null),
        )
      })
      if (!r.quiz) card.append(own('pick.own', 'pencil'))
      return left(r, card)
    }
    const on = new Set()
    const go = el('button.btn.main.wide', { disabled: true, onclick: () => act.say(r.options.filter((_, i) => on.has(i)).map((o) => o.label).join(t('sep'))) }, t('pick.send'))
    r.options.forEach((o, i) => {
      const b = el('button.opt.t3.check', { role: 'checkbox', 'aria-checked': 'false' }, icon('box'), el('span.name', {}, o.label, o.note ? el('span.desc', {}, o.note) : null))
      b.addEventListener('click', () => {
        on.has(i) ? on.delete(i) : on.add(i)
        const yes = on.has(i)
        b.setAttribute('aria-checked', String(yes))
        b.classList.toggle('t2', yes)
        b.classList.toggle('t3', !yes)
        b.firstChild.replaceWith(icon(yes ? 'boxOn' : 'box'))
        go.disabled = on.size === 0
      })
      card.append(b)
    })
    card.append(own('pick.ownMulti', 'box'), go)
    return left(r, card)
  }

  function need(r) {
    const c = r.card
    const isAsk = r.type === 'ask_card'
    if (['handed', 'accepted', 'declined'].includes(r.status)) {
      const sub = { handed: s.mail ? 'need.wait' : 'need.waitBack', accepted: 'need.accepted', declined: 'need.declined' }[r.status]
      return left(
        r,
        el('div.card.given', {}, el('p.name', {}, isAsk ? t('need.given', { ...V(), title: c.title }) : t('need.givenShort', V())), el('p.small', {}, t(r.net ? 'note.net' : sub, V()))),
      )
    }
    const card = el('div.card.need', {}, el('p.small', {}, t(isAsk ? 'need.ready' : 'intro.ready')))
    if (isAsk)
      card.append(
        el('p.title', {}, c.title),
        el('p.text', {}, c.one_line),
        el('p.head', {}, t('need.done')),
        el('ol.items', {}, ...c.items.map((x, i) => el('li', {}, el('span.n', {}, i + 1), el('span', {}, x)))),
      )
    else
      card.append(
        ...['who', 'about', 'want'].map((k) => el('p.three', {}, el('span.mute', {}, t(`intro.${k}`, V())), c[k])),
      )
    if (r.changed.length) card.append(el('p.changed', {}, t('need.changed', { what: r.changed.join(t('sep')) })))
    if (r.status === 'open')
      card.append(
        el(
          'div.two',
          {},
          el('button.btn.gray', { onclick: () => act.write('say.edit') }, t('need.edit')),
          el('button.btn.main', { onclick: () => act.give(c.card_id) }, t('need.give', V())),
        ),
      )
    return left(r, card)
  }

  function running(r) {
    const c = r.card
    const steps = (c.steps ?? []).map((x) =>
      el(
        `li.${x.state}`,
        {},
        el('span.mark', {}, x.state === 'doing' ? icon('spin', 'spin') : icon(x.state === 'done' ? 'done' : 'todo')),
        // A finished line is written out ("thought of the gameplay: fruit falling"), and what is in progress goes on a new small line below saying what it is doing now
        el('div', {}, el('p', {}, x.label, x.state === 'done' && x.note ? colon + x.note : null), x.state === 'doing' && x.note ? el('p.tiny', {}, x.note) : null),
      ),
    )
    return left(
      r,
      el(
        'div.card.make',
        {},
        r.shot ? picture(r.shot, 'half', t('build.preview'), r.k) : null,
        el('div.in', {}, el('p.name', {}, t('build.doing', { title: c.title })), steps.length ? el('ol.steps', {}, ...steps) : null, el('p.tiny', {}, t('build.eta'))),
      ),
    )
  }
  function built(r) {
    const c = r.card
    if (r.closed) return left(r, el('div.card.given', {}, el('p.name', {}, c.title), el('p.small', {}, t('build.closed'))))
    const card = el(
      'div.card.make',
      {},
      r.shot ? picture(r.shot, 'shot', t('build.shot')) : null,
      el(
        'div.in',
        {},
        el('p.name', {}, c.title),
        el('p.tiny', {}, Number.isInteger(c.builds_left) ? t('build.left', { n: c.builds_left }) : t('build.keep')),
        httpsUrl(c.url) ? link('.btn.main.wide.open', c.url, t('build.open')) : null,
        r.canDelete ? el('button.plain.red', { onclick: () => act.removePage(c.page_id) }, t('build.del')) : null,
      ),
    )
    if (!r.intro) return left(r, card)
    return left(r, card, el('p.small.more', {}, t('build.introMore')), link('.btn.soft.inline', act.appUrl(), t('app.get')))
  }

  function quote(r) {
    const c = r.card
    const note = t('quote.note', V())
    const own = c.note && !note.startsWith(c.note) ? c.note : null
    return left(
      r,
      el(
        `div.card.quote${r.expired ? '.over' : ''}`,
        {},
        el('p.title', {}, c.title),
        el('ul.lines', {}, ...c.lines.map((l) => el('li', {}, el('span', {}, l.label), el('span.amount', {}, l.amount)))),
        el('p.sum', {}, el('span', {}, t('quote.total')), el('span.amount', {}, c.total)),
        own ? el('p.small', {}, own) : null,
        c.valid_until ? el('p.small', {}, t(r.expired ? 'quote.expired' : 'quote.until', { date: day(c.valid_until) })) : null,
        el('p.small.foot', {}, note),
      ),
    )
  }

  /** One made by the owner's written rules: looks like the quote, no total */
  function sheet(r) {
    const c = r.card
    return left(
      r,
      el(
        'div.card.quote.sheet-card',
        {},
        el('p.title', {}, c.title),
        el('ul.lines', {}, ...c.rows.map((x) => el('li', {}, el('span.mute', {}, x.label), el('span.value', {}, x.text)))),
        el('p.small.foot', {}, c.note),
      ),
    )
  }

  const draw = {
    say(r) {
      if (r.from !== 'me') {
        if (r.hi) return left(r, ...bubble({ text: t(s.card.clone_name ? 'open.hiNamed' : 'open.hi', { ...V(), clone: s.card.clone_name }) }))
        if (r.waitSay) return left(r, ...bubble({ text: t('ask.waitSay', V()) }))
        if (r.help)
          return left(r, el('div.bubble', {}, icon('tailL', 'tail'), el('p', {}, t('open.help')), ...r.help.map((x) => el('p', {}, x)), el('p.mute', {}, t('open.limit', V()))))
        if (r.plays)
          return left(
            r,
            el('div.bubble', {}, icon('tailL', 'tail'), t('open.play')),
            ...r.plays.map((p) => el('button.btn.main.play', { onclick: () => act.say(t(`play.${p}`, V())) }, t(`play.${p}`, V()))),
          )
        return left(r, ...bubble(r))
      }
      const under = { login: 'note.login', name: 'note.name', net: 'note.net', failed: 'note.failed' }[r.status]
      return right(
        r,
        el('div.bubble.mine', {}, icon('tailR', 'tail'), ...withLinks(r.text)),
        under ? el(r.status === 'failed' || r.status === 'login' || r.status === 'name' ? 'button.tiny.under' : 'p.tiny.under', { onclick: () => act.poke(r.out) }, t(under)) : null,
      )
    },
    line: (r) => el(`p.line${r.big ? '.big' : ''}`, {}, t(r.key, V()), r.title ? colon + r.title : null),
    // A notification sent to everyone who has visited, with a "stop receiving" line below
    stop: () => el('p.line', {}, el('button.plain', { onclick: act.stopNews }, t('news.stop'))),
    earlier: () => el('p.line', {}, el('button.plain', { onclick: act.signInBack }, t('earlier'))),
    ask,
    ask_card: need,
    intro_card: need,
    build_run: running,
    build_done: built,
    build_failed: (r) => left(r, el('div.card.given', {}, el('p.name', {}, r.card.title), el('p.small', {}, t('build.failed')))),
    quote,
    sheet,
    score(r) {
      const b = el(
        'div.card.score',
        {},
        el('p.big', {}, t('quiz.score', { n: r.score })),
        r.total ? el('p.small', {}, t('quiz.of', { n: r.total })) : null,
        r.note ? el('p.text', {}, r.note) : null,
        el(
          'div.two',
          {},
          el('button.btn.soft', { onclick: () => act.say(t('quiz.again')) }, t('quiz.again')),
          el('button.btn.soft', { onclick: () => act.image('quiz', r) }, t('img.save')),
        ),
      )
      return left(r, b)
    },
    recap: (r) =>
      el(
        'div.card.recap.full',
        {},
        el('p.title', {}, t('recap.title', V())),
        el('ul', {}, ...r.lines.map((x) => el('li', {}, x))),
        el('div.sign', {}, el('span', {}, owner()), ownerAv(32), act.qr()),
        el(
          'div.two',
          {},
          el('button.btn.soft', { onclick: () => act.image('recap', r) }, t('img.save')),
          act.canShare ? el('button.btn.soft', { onclick: () => act.share(r) }, t('img.share')) : null,
        ),
      ),
    app: (r) =>
      el(
        'div.card.app.full',
        {},
        el(
          'div.top',
          {},
          appIcon(44),
          // While waiting for the owner to agree: install the app and you are notified at once when approved (the server registered this account's phone to push "the other side agreed" when they agree)
          el('div', {}, el('p.name', {}, t(r?.wait ? 'app.waitTitle' : 'app.title', V())), r?.wait ? null : el('p.small', {}, t('app.sub'))),
        ),
        link('.btn.soft.wide', act.appUrl(), t('app.get')),
      ),
    file(r) {
      if (IMAGE.test(r.file.mime)) {
        const p = picture(r.file, 'photo', r.file.name)
        return left(r, r.title ? el('div.bubble', {}, icon('tailL', 'tail'), r.title) : null, p)
      }
      return left(r, r.title ? el('div.bubble', {}, icon('tailL', 'tail'), r.title) : null, fileCard(r.file, false, null, true))
    },
    myfile(r) {
      const under = { uploading: 'note.uploading', net: 'note.net', failed: 'note.failed' }[r.status]
      return right(r, fileCard(r.file, true, r.status === 'uploading' ? t(under) : null, false), under && r.status !== 'uploading' ? el('button.tiny.under', { onclick: () => act.poke(r.out) }, t(under)) : null)
    },
  }
  return (r) => draw[r.type](r)
}

/** Avatar address: a same-site path given by the server (/u/..., /w/api/...), nothing else goes into the page */
export const httpsOrPath = (u) => (typeof u === 'string' && /^\/(u|w\/api)\/[A-Za-z0-9._/-]+(\?v=\d+)?$/.test(u) ? u : null)
