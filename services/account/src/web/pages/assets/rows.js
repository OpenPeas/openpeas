// A conversation laid out as rows from top to bottom (screen web-clone-chat). It only computes, never draws or touches the network, and the same conversation always gives the same result: before and after a refresh, or on another device, it looks identical.
// Each row is {k: stable id, type, ...}; drawing is in view.js.
const TEN_MIN = 10 * 60_000
/** "In progress" with no new activity for this long counts as not done: the clone went offline or the owner took over, so the closing line may never arrive. If a newer one comes later, draw by the newer one */
export const STALE_MAKING = TEN_MIN
/** How many lines must have been said before the download card and the after-chat card appear */
export const FEW = 3
/** The link carried by the clone's line "you can have one too" (INVITE_URL in the PC core clone/mod.rs): once it said this line, the download card does not appear */
export const INVITE_LINK = 'openpeas.com/download'
const BYE =
  /(再见|拜拜|回见|先这样|谢谢|多谢|感谢|\bbye\b|goodbye|see you|thank you|thanks|\bthx\b|ありがとう|さようなら|またね|감사|고마워|안녕히|merci|au revoir|gracias|adiós|hasta luego)/i
export const isBye = (s) => typeof s === 'string' && s.length <= 40 && BYE.test(s)

/**
 * Things like telling the clone "delete what you remember about me": show a confirmation first, do not send as an ordinary line. **Only if the whole line means exactly this**:
 * "did you forget the price I said last time" and "don't forget me" are sent to the clone as usual, and it handles them itself.
 */
const FORGET = [
  /^(请|麻烦你?|你|能不能|可以)*(忘了|忘掉|忘记)我(吧|好吗|行吗|可以吗)?$/, // zh-ok: Chinese "forget me" phrasing
  /^(请|麻烦你?|你|能不能|可以)*把我(给)?(忘了|忘掉|忘记)(吧|好吗|行吗|可以吗)?$/, // zh-ok: Chinese "forget me" phrasing
  /^(请|麻烦你?|你|能不能|可以)*把?你?(记得|记住|记着|关于|存着?)(的)?(关于)?我(的)?(东西|事情?|信息|资料|记忆|一切|所有)*(都|全都|全部)?(给)?(删了|删掉|删除|清掉|清除|忘了|忘掉|忘记)(吧|好吗|行吗|可以吗)?$/, // zh-ok: Chinese "forget me" phrasing
  /^(请|麻烦你?|你|能不能|可以)*(删了|删掉|删除|清掉|清除|忘掉|忘了)(你)?(所有|全部)?(记得|记住|关于)(的)?(关于)?我(的)?(东西|事情?|信息|资料|记忆|一切|所有)*(吧|好吗|行吗|可以吗)?$/, // zh-ok: Chinese "forget me" phrasing
  /^(please|canyou|couldyou)*forget(about)?me(now|please)*$/,
  /^(please|canyou|couldyou)*(delete|erase|forget)(what|everything|all)(that)?you(know|remember|have)(about|on)me(please)?$/,
  /^(私|わたし|僕|俺)のこと(を|は)?忘れて(ください|ほしい)?$/,
  /^(나|저)를?(좀)?잊어(줘|주세요|줄래요?)?$/,
  /^(sil(te|vous)plaît|svp)*oublie[zs]?moi(sil(te|vous)plaît|svp)*$/,
  /^(porfavor)*(olvídame|olvídeme|olvídatedemí)(porfavor)*$/,
]
export function wantsForget(text) {
  const s = text.toLowerCase().replace(/[\s,.!?;:'"’“”\-~，。！？；：、～…「」]/g, '')
  return s.length <= 40 && FORGET.some((re) => re.test(s))
}

/** The last few lines carried along when reporting (said by the person or the clone, the grey lines in between do not count), in ascending order of number */
export const lastSeqs = (items, n) => items.filter((m) => m.from !== 'system' && !m.unreadable).slice(-n).map((m) => m.seq)

const isAsk = (c) => (c?.kind === 'clarify' || c?.kind === 'quiz') && c.question && c.options?.length > 0
/** The two cards for building something (S6b): in progress, and done. Of the same thing (build_id, or which page if none) only the last card is kept */
const madeId = (c) => (c?.kind === 'build_run' ? c.build_id : c?.kind === 'build_done' ? (c.build_id ?? c.page_id) : undefined)

/** The card re-issued after "edit": what differs from the previous one */
export function changedIn(now, before) {
  if (!before) return []
  if (now.kind === 'intro_card') return ['who', 'about', 'want'].filter((k) => now[k] !== before[k]).map((k) => now[k])
  return [
    ...(now.title === before.title ? [] : [now.title]),
    ...(now.one_line === before.one_line ? [] : [now.one_line]),
    ...now.items.filter((x) => !before.items.includes(x)),
  ]
}

export function rows(s) {
  const out = []
  const push = (r) => out.push(r)
  let who = null // who said the previous line: of several lines in a row only the first is labelled
  const said = (k, from, part) => {
    push({ k, type: 'say', from, label: from !== 'me' && who !== from, ...part })
    who = from
  }
  const line = (k, key, more) => {
    push({ k, type: 'line', key, ...more })
    who = null
  }

  // Opening: the clone speaks first
  said('o1', 'clone', { hi: true })
  if (s.canHelp.length) said('o2', 'clone', { help: s.canHelp })
  if (s.plays.length) said('o3', 'clone', { plays: s.plays })
  if (!s.signedIn && s.out.length === 0) push({ k: 'earlier', type: 'earlier' })

  const items = s.items
  const latest = new Map() // card_id, thing built -> the index where it last appeared
  const shots = new Map() // thing built -> the latest half-finished picture
  const before = new Map() // index -> the card as it was before its edit
  const status = new Map() // card_id -> how far it has got
  let forgotten = -1
  let lastAsk = -1
  let lastMine = -1
  let stopped = false // whether "stop receiving" was tapped
  items.forEach((m, i) => {
    const c = m.card
    const made = madeId(c)
    if (made) {
      latest.set(made, i)
      if (c.kind === 'build_run' && m.files?.[0]) shots.set(made, m.files[0])
    }
    if (m.event === 'no_broadcast') stopped = true
    if (c?.card_id) {
      const old = latest.get(c.card_id)
      if (old !== undefined) before.set(i, items[old].card)
      latest.set(c.card_id, i)
      if (c.status && c.status !== 'open') status.set(c.card_id, c.status)
    }
    if (m.event === 'card_handed' && !status.has(m.card_id)) status.set(m.card_id, 'handed')
    if (m.event === 'card_accepted') status.set(m.card_id, 'accepted')
    if (m.event === 'card_declined') status.set(m.card_id, 'declined')
    if (m.event === 'forgotten') forgotten = i
    if (isAsk(c)) lastAsk = i
    if (m.from === 'visitor') lastMine = i
  })
  // Tapped "hand to" and still on the way: collapse to a row at once. If login or accepting the terms is still missing it does not count, and the card stays open.
  // If the clone issues a new card meanwhile, what is handed over is not the one he saw, and chat.js stops
  const onWay = new Map(s.out.filter((o) => o.give && (o.status === 'sending' || o.status === 'net')).map((o) => [o.give, o.status]))
  for (const id of [...onWay.keys(), ...s.handed]) if (!status.has(id)) status.set(id, 'handed')
  const titleOf = (id) => (latest.has(id) ? items[latest.get(id)].card.title : undefined)

  let mine = 0
  let byeOrGap = false // the after-chat card appears only once per chat
  let appShown = false
  let lastAt = 0
  const recap = (k) => {
    if (byeOrGap) return
    const lines = items
      .filter((m) => m.from === 'visitor' && m.text && !isBye(m.text) && m.text.trim().length >= 4)
      .slice(0, 40)
      .map((m) => m.text.trim().split('\n')[0])
    if (lines.length === 0) return
    byeOrGap = true
    push({ k, type: 'recap', lines: [...new Set(lines)].slice(0, 3) })
    who = null
  }
  const app = () => {
    if (appShown) return
    appShown = true
    push({ k: 'app', type: 'app' })
    who = null
  }
  // If the clone itself sent the after-chat card, do not issue one ourselves
  if (items.some((m) => m.card?.kind === 'recap')) byeOrGap = true
  // The clone said "you can have a clone like this too" with the download link (batch item 7.7): the download card is not shown in this conversation, neither before nor after
  if (items.some((m) => m.from === 'clone' && typeof m.text === 'string' && m.text.includes(INVITE_LINK))) appShown = true

  items.forEach((m, i) => {
    const k = `m${m.seq}`
    if (mine >= FEW && lastAt && m.server_ms - lastAt >= TEN_MIN && m.from !== 'system') recap('recap')
    if (m.from !== 'system') lastAt = m.server_ms
    if (m.unreadable) return line(k, 'unreadable')
    if (m.from === 'system') {
      // The download card was already shown while waiting for approval: do not show a second one in this conversation
      if (m.event === 'accepted') {
        appShown = true
        return line(k, 'ask.ok')
      }
      if (m.event === 'forget_requested') return forgotten > i ? undefined : line(k, s.online ? 'forget.doing' : 'forget.asked')
      if (m.event === 'forgotten') return said(k, 'clone', { key: 'forget.done' })
      // card_handed: the card collapses into one row, which is the reply; "anything else?" is said by the clone itself (protocol-people section 9 C5b)
      if (m.event === 'no_broadcast') return line(k, 'news.stopped')
      if (m.event === 'card_accepted' || m.event === 'card_declined') {
        const title = titleOf(m.card_id)
        line(k, m.event === 'card_accepted' ? 'need.accepted' : 'need.declined', title ? { title } : {})
        if (m.note) said(`${k}n`, 'owner', { text: m.note })
        return
      }
      return // kinds added in the future that old web pages do not know are not shown
    }
    if (m.from === 'visitor') {
      mine += 1
      if (m.text) said(k, 'me', { text: m.text })
      for (const f of m.files ?? []) {
        push({ k: `${k}${f.file_id}`, type: 'myfile', file: f })
        who = 'me'
      }
      if (isBye(m.text) && mine >= FEW) recap('recap')
      return
    }
    const from = m.from
    const report = from === 'clone' ? { seq: m.seq, reported: s.reported.has(m.seq) } : {}
    const c = m.card
    // In progress, done: of the same thing only the last card is kept, replaced in place
    const made = madeId(c)
    const stale = made !== undefined && latest.get(made) !== i
    // Text already on the card is not shown twice (protocol-people section 5): the question and the line are the same; the line carried with an organized card reads the card out, so only the opening line is shown as usual
    const echo = c && (m.text === c.question || ((c.kind === 'ask_card' || c.kind === 'intro_card') && !/^(你好|Hi|Hello|こんにちは|안녕|Bonjour|Hola)/i.test(m.text ?? '')))
    // The first "in progress" and "OK, I will make a fruit-catching game for Lin." are the same entry (protocol-people section 5): even if the card is later replaced, the line stays as it was
    if (m.text && !echo) said(`${k}t`, from, { text: m.text, sources: m.sources, ...report })
    if (made) {
      if (stale) return
      const row = { k: `b${made}`, label: who !== from, from, ...report, card: c }
      if (c.kind === 'build_run') push({ ...row, type: c.state === 'failed' || s.now - m.server_ms > STALE_MAKING ? 'build_failed' : 'build_run', shot: shots.get(made) })
      else {
        // Deleted, withdrawn, expired: all written as "this has been put away"
        const closed = (c.page_state ?? 'live') !== 'live' || s.deleted.has(c.page_id) || (c.expires_ms ?? Infinity) <= s.now
        push({ ...row, type: 'build_done', shot: m.files?.[0], closed, intro: c.page_kind === 'intro', canDelete: !closed && s.pages.get(c.page_id)?.can_delete === true })
        app()
      }
      who = from
      return
    }
    if (isAsk(c)) {
      const live = i === lastAsk && lastMine < i && !s.out.some((o) => o.text && o.status !== 'failed')
      if (c.kind === 'quiz' && c.note) said(`${k}n`, from, { text: c.note, ...report })
      if (live) {
        push({ k: `${k}q`, type: 'ask', label: who !== from, from, ...report, quiz: c.kind === 'quiz', question: c.question, options: c.options, multi: c.multi === true })
        who = from
      } else said(`${k}q`, from, { text: c.question, ...report })
    } else if (c?.kind === 'quiz' && c.score !== undefined) {
      push({ k: `${k}c`, type: 'score', label: who !== from, from, ...report, score: c.score, total: c.total, note: c.note })
      who = from
    } else if (c?.kind === 'clarify' || c?.kind === 'quiz') {
      const text = [c.question, c.note].filter((x) => x && x !== m.text).join('\n')
      if (text) said(`${k}q`, from, { text, ...report })
    } else if (c?.kind === 'ask_card' || c?.kind === 'intro_card') {
      const old = latest.get(c.card_id) !== i
      const st = old ? 'old' : (status.get(c.card_id) ?? 'open')
      const changed = changedIn(c, before.get(i))
      push({ k: `${k}c`, type: c.kind, label: who !== from, from, ...report, card: c, status: st, changed, net: onWay.get(c.card_id) === 'net' })
      who = from
    } else if (c?.kind === 'quote') {
      push({ k: `${k}c`, type: 'quote', label: who !== from, from, ...report, card: c, expired: c.valid_until ? Date.parse(c.valid_until) <= s.now : false })
      who = from
    } else if (c?.kind === 'sheet' && Array.isArray(c.rows)) {
      push({ k: `${k}c`, type: 'sheet', label: who !== from, from, ...report, card: c })
      who = from
    } else if (c?.kind === 'recap' && Array.isArray(c.items) && c.items.length) {
      push({ k: 'recap', type: 'recap', lines: c.items.slice(0, 3) })
      who = null
    }
    if (m.broadcast && !stopped) push({ k: `${k}s`, type: 'stop' })
    for (const f of m.files ?? []) {
      push({ k: `${k}${f.file_id}`, type: 'file', label: who !== from, from, ...report, file: f, title: c?.kind === 'file' ? c.title : undefined })
      who = from
    }
    if ((from === 'clone' || from === 'owner') && mine >= FEW) app()
    if (c?.kind === 'quiz' && c.score !== undefined) app()
  })
  if (mine >= FEW && lastAt && s.openedMs - lastAt >= TEN_MIN) recap('recap')

  for (const o of s.out) {
    if (o.give) continue // visible on the card
    if (o.landed) continue // the long poll already brought this line back first
    if (o.file) push({ k: o.id, type: 'myfile', file: o.file, status: o.status, out: o.id })
    else push({ k: o.id, type: 'say', from: 'me', label: false, text: o.text, status: o.status, out: o.id, stranger: !s.signedIn })
    who = 'me'
  }

  // The last grey line at the bottom: waiting for approval > today's chat is full > clone offline > clone thinking how to reply
  const sending = s.out.some((o) => o.status === 'login' || o.status === 'name')
  const last = items.filter((m) => m.from !== 'system').pop()
  // Waiting for the owner to agree (web-clone-chat section 4): the clone says one line on the spot, with a download card below (counted as already shown in this conversation);
  // the input box is replaced by a status bar there (chat.js). No mention of sending e-mail, the old grey line is dropped
  if (s.state === 'waiting_owner') {
    said('wait', 'clone', { waitSay: true })
    if (!appShown) {
      appShown = true
      push({ k: 'app', type: 'app', wait: true })
      who = null
    }
  } else if (s.state === 'open' && !sending) {
    if (s.over) line('over', 'quota.over')
    else if (!s.online && (last?.from === 'visitor' || s.out.some((o) => !o.give)))
      line('off', s.offReason === 'computer' ? 'off.computer' : 'off.owner', { big: true })
    // When each line waits for the owner's approval: do not say who is waiting, only that the clone is thinking; if the owner has not tapped, say the owner will see this and reply
    else if (s.thinking && s.online && last?.from === 'visitor') line('thinking', s.thinking === 'now' ? 'think.now' : 'think.owner', { big: true })
  }
  return out
}
