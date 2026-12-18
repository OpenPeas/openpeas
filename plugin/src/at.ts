// "@name ..." typed in a window: a line that starts with the name of
// someone in this window's people list is for that person. It goes to the core as the person typed it and
// never to Claude : Claude would take words meant for someone else as instructions.
//
// Rules this file keeps (and tests):
// - Only names the core listed for this window count. With no list nothing is taken, nothing is sent
//   and nothing is shown: a user without contacts sees no change.
// - Once a line is taken for a person it never goes to Claude, whatever goes wrong after that.
// - One press of Enter is sent once: the same line pressed again while it is on its way, or typed
//   again after no answer came, is the same one (the same `call_id`).
// - What is said never says more than is so: "Sent to {name}" only when the core says `sent`.

import type { Lang } from './switched.ts'

/** Someone in this window's people list, as the core lists them. */
export type Here = { contact_ref: string; name: string }
/** The list and its mark: the core sends a new one when the mark is not its own. */
export type Roster = { rev: string; list: Here[] }

/** Before the core said who is here. */
export const NOBODY: Roster = { rev: '0', list: [] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `people_here` of hello, `people` of next: the list, or none when there is none in it to take. */
export function readRoster(v: unknown): Roster | undefined {
  if (!isObj(v) || typeof v.rev !== 'string' || v.rev === '' || !Array.isArray(v.list)) return undefined
  const list: Here[] = []
  for (const p of v.list) {
    if (!isObj(p) || typeof p.contact_ref !== 'string' || typeof p.name !== 'string') continue
    if (p.contact_ref !== '' && p.name !== '') list.push({ contact_ref: p.contact_ref, name: p.name })
  }
  return { rev: v.rev, list }
}

// ------------------------------------------------------------------ whose line it is

/** What ends a name besides a blank; `.`, `/`, `-` do not (a file's name). The core has the same. */
const MARK = '，。：；！？、,:;!?'
// `White_Space`, not `\s`: what the core's `char::is_whitespace` is.
const BLANK_FIRST = /^\p{White_Space}/u
const LEADING = /^\p{White_Space}+/u
const TRAILING = /\p{White_Space}+$/u
const MARKS = new RegExp(`^[${MARK}\\p{White_Space}]+`, 'u')

/**
 * Whose name a line starts with, and the rest of it: `@` or `＠` (after blanks), one of `names`, then
 * a blank, one of MARK or the end; the longest name first. The same rule as the core's `at_line`
 * (docs/protocol/samples/people/window/at-lines.json tests both).
 */
export function atLine(line: string, names: readonly string[]): { name: string; text: string } | undefined {
  const s = line.replace(LEADING, '')
  if (!s.startsWith('@') && !s.startsWith('＠')) return undefined
  const rest = s.slice(1)
  const longestFirst = names.filter((n) => n !== '').sort((a, b) => [...b].length - [...a].length)
  for (const name of longestFirst) {
    if (!rest.startsWith(name)) continue
    let after = rest.slice(name.length)
    if (after !== '' && MARK.includes(after.charAt(0))) after = after.replace(MARKS, '')
    else if (after !== '' && !BLANK_FIRST.test(after)) continue
    return { name, text: after.replace(LEADING, '').replace(TRAILING, '') }
  }
  return undefined
}

/** A prompt as the hook gets it (the fields looked at). */
export type Typed = {
  text: string
  origin: { kind: string }
  command?: unknown
  isMeta?: boolean
  attachments?: readonly unknown[]
}

/** A line for a person: from here on it is theirs, never Claude's. */
export type Claim = {
  name: string
  /** None: two people here have that name. */
  contact_ref: string | undefined
  /** The whole line as typed, "@name" and all. */
  line: string
  attached: boolean
}

/**
 * The line's person, or none (it goes to Claude as ever). Only what the person typed here and
 * pressed Enter on: not a slash command, a phone's words handed in, another session's message.
 */
export function claim(e: Typed, here: readonly Here[]): Claim | undefined {
  if (here.length === 0 || e.origin.kind !== 'composer' || e.command || e.isMeta) return undefined
  const at = atLine(
    e.text,
    here.map((p) => p.name),
  )
  if (!at) return undefined
  const who = here.filter((p) => p.name === at.name)
  return {
    name: at.name,
    contact_ref: who.length === 1 ? who[0]?.contact_ref : undefined,
    line: e.text,
    attached: (e.attachments?.length ?? 0) > 0,
  }
}

// ------------------------------------------------------------------ what is said in the window

/** What became of a line, for the one line shown in the window. */
export type Outcome =
  | 'sent'
  | 'waiting'
  | 'key_changed'
  | 'terms'
  | 'kept'
  | 'offline'
  | 'unknown'
  | 'attached'
  | 'changed'
  | 'not_in_window'
  | 'ambiguous_name'
  | 'empty'
  | 'too_long'
  | 'unreachable'
  | 'limit'
  | 'failed'

const SAID: Record<Lang, Record<Outcome, string>> = {
  zh: {
    sent: '发给{name}了',  // zh-ok: plugin locale table
    waiting: '给{name}的这句存下了，联网后送到',  // zh-ok: plugin locale table
    key_changed: '给{name}的这句存下了，要先在手机上确认{name}的新设备',  // zh-ok: plugin locale table
    terms: '给{name}的这句存下了，要先在手机上同意新的用户协议',  // zh-ok: plugin locale table
    kept: '给{name}的这句存下了，还没送到，在手机上看一眼',  // zh-ok: plugin locale table
    offline: '这句是给{name}的，没发出去，CouchShip 好了再发',  // zh-ok: plugin locale table
    unknown: '给{name}的这句不知道发出去没有，在手机上看一眼',  // zh-ok: plugin locale table
    attached: '这里只能发文字，这句没发给{name}，图片和文件在手机上发',  // zh-ok: plugin locale table
    changed: '窗口里的人刚变过，再看一眼，这句没发出去',  // zh-ok: plugin locale table
    not_in_window: '{name}已经不在这个窗口里了，这句没发出去',  // zh-ok: plugin locale table
    ambiguous_name: '这个窗口里有两个人都叫{name}，这句没发出去，在手机上选一个再发',  // zh-ok: plugin locale table
    empty: '只写了名字，没发给{name}，后面空一格接着写',  // zh-ok: plugin locale table
    too_long: '太长了，没发给{name}，10000 字以内才发得出去',  // zh-ok: plugin locale table
    unreachable: '{name}现在收不到你的消息，这句没送到',  // zh-ok: plugin locale table
    limit: '今天发得太多了，这句没发给{name}，明天再发',  // zh-ok: plugin locale table
    failed: '这句没发给{name}，再发一次',  // zh-ok: plugin locale table
  },
  en: {
    sent: 'Sent to {name}',
    waiting: 'Your message to {name} is saved and goes out once you are online',
    key_changed: 'Your message to {name} is saved. Confirm {name}’s new device on your phone first',
    terms: 'Your message to {name} is saved. Agree to the new terms on your phone first',
    kept: 'Your message to {name} is saved but not delivered yet. Take a look on your phone',
    offline: 'This was for {name} and was not sent. Send it again once CouchShip is running',
    unknown: 'Not sure whether your message to {name} went out. Take a look on your phone',
    attached:
      'Only text can be sent from here, so this was not sent to {name}. Send pictures and files from your phone',
    changed: 'The people in this window just changed. Look again; this was not sent',
    not_in_window: '{name} is no longer in this window, so this was not sent',
    ambiguous_name: 'Two people in this window are called {name}, so this was not sent. Pick one on your phone',
    empty: 'Only the name was written, so nothing was sent to {name}. Add a space and your message',
    too_long: 'Too long, so this was not sent to {name}. Keep it within 10,000 characters',
    unreachable: '{name} can’t receive your messages right now, so this was not delivered',
    limit: 'Too many messages today, so this was not sent to {name}. Try again tomorrow',
    failed: 'This was not sent to {name}. Send it again',
  },
  ja: {
    sent: '{name}さんに送りました',
    waiting: '{name}さんへのメッセージを保存しました。オンラインになったら届きます',
    key_changed: '{name}さんへのメッセージを保存しました。先にスマホで{name}さんの新しいデバイスを確認してください',
    terms: '{name}さんへのメッセージを保存しました。先にスマホで新しい利用規約に同意してください',
    kept: '{name}さんへのメッセージを保存しましたが、まだ届いていません。スマホで確認してください',
    offline: '{name}さんへのメッセージは送られていません。CouchShip が動いてからもう一度送ってください',
    unknown: '{name}さんへのメッセージが送られたかどうか分かりません。スマホで確認してください',
    attached:
      'ここから送れるのは文字だけなので、{name}さんには送っていません。画像やファイルはスマホから送ってください',
    changed: 'このウィンドウのメンバーが変わったばかりです。確認してください。まだ送っていません',
    not_in_window: '{name}さんはもうこのウィンドウにいないため、送っていません',
    ambiguous_name: 'このウィンドウに{name}さんが2人いるため、送っていません。スマホで選んで送ってください',
    empty: '名前だけなので、{name}さんには送っていません。スペースに続けて書いてください',
    too_long: '長すぎるため、{name}さんには送っていません。10000 文字以内にしてください',
    unreachable: '{name}さんは今メッセージを受け取れないため、届いていません',
    limit: '今日は送りすぎたため、{name}さんには送っていません。明日もう一度送ってください',
    failed: '{name}さんに送れませんでした。もう一度送ってください',
  },
  ko: {
    sent: '{name}님에게 보냈습니다',
    waiting: '{name}님에게 보내는 말을 저장했습니다. 인터넷에 연결되면 전달됩니다',
    key_changed: '{name}님에게 보내는 말을 저장했습니다. 먼저 휴대폰에서 {name}님의 새 기기를 확인하세요',
    terms: '{name}님에게 보내는 말을 저장했습니다. 먼저 휴대폰에서 새 이용약관에 동의하세요',
    kept: '{name}님에게 보내는 말을 저장했지만 아직 전달되지 않았습니다. 휴대폰에서 확인하세요',
    offline: '{name}님에게 보내는 말인데 보내지 못했습니다. CouchShip이 켜지면 다시 보내세요',
    unknown: '{name}님에게 보낸 말이 전송됐는지 알 수 없습니다. 휴대폰에서 확인하세요',
    attached: '여기서는 글만 보낼 수 있어 {name}님에게 보내지 않았습니다. 사진과 파일은 휴대폰에서 보내세요',
    changed: '이 창의 사람이 방금 바뀌었습니다. 다시 확인하세요. 보내지 않았습니다',
    not_in_window: '{name}님은 이제 이 창에 없어 보내지 않았습니다',
    ambiguous_name: '이 창에 {name}님이 두 명이라 보내지 않았습니다. 휴대폰에서 골라 보내세요',
    empty: '이름만 적어서 {name}님에게 보내지 않았습니다. 한 칸 띄고 이어서 쓰세요',
    too_long: '너무 길어서 {name}님에게 보내지 않았습니다. 10000자 이내로 줄이세요',
    unreachable: '{name}님이 지금 메시지를 받을 수 없어 전달되지 않았습니다',
    limit: '오늘 너무 많이 보내서 {name}님에게 보내지 않았습니다. 내일 다시 보내세요',
    failed: '{name}님에게 보내지 못했습니다. 다시 보내세요',
  },
  fr: {
    sent: 'Envoyé à {name}',
    waiting: 'Votre message à {name} est enregistré et partira dès que vous serez en ligne',
    key_changed: 'Votre message à {name} est enregistré. Confirmez d’abord son nouvel appareil sur votre téléphone',
    terms: 'Votre message à {name} est enregistré. Acceptez d’abord les nouvelles conditions sur votre téléphone',
    kept: 'Votre message à {name} est enregistré mais pas encore remis. Vérifiez sur votre téléphone',
    offline: 'Ce message pour {name} n’est pas parti. Renvoyez-le quand CouchShip sera lancé',
    unknown: 'Impossible de savoir si votre message à {name} est parti. Vérifiez sur votre téléphone',
    attached: 'Seul le texte peut partir d’ici : rien n’a été envoyé à {name}. Envoyez images et fichiers du téléphone',
    changed: 'Les personnes de cette fenêtre viennent de changer. Vérifiez : le message n’est pas parti',
    not_in_window: '{name} n’est plus dans cette fenêtre : le message n’est pas parti',
    ambiguous_name: 'Deux personnes s’appellent {name} ici : le message n’est pas parti. Choisissez sur le téléphone',
    empty: 'Il n’y a que le nom : rien n’a été envoyé à {name}. Ajoutez un espace puis votre message',
    too_long: 'Trop long : rien n’a été envoyé à {name}. Restez sous 10 000 caractères',
    unreachable: '{name} ne peut pas recevoir vos messages pour l’instant : celui-ci n’est pas arrivé',
    limit: 'Trop de messages aujourd’hui : rien n’a été envoyé à {name}. Réessayez demain',
    failed: 'Le message n’a pas été envoyé à {name}. Renvoyez-le',
  },
  es: {
    sent: 'Enviado a {name}',
    waiting: 'Tu mensaje para {name} está guardado y saldrá cuando tengas conexión',
    key_changed: 'Tu mensaje para {name} está guardado. Antes confirma su nuevo dispositivo en el teléfono',
    terms: 'Tu mensaje para {name} está guardado. Antes acepta los nuevos términos en el teléfono',
    kept: 'Tu mensaje para {name} está guardado, pero aún no ha llegado. Míralo en el teléfono',
    offline: 'Esto era para {name} y no se ha enviado. Envíalo de nuevo cuando CouchShip funcione',
    unknown: 'No se sabe si tu mensaje para {name} ha salido. Míralo en el teléfono',
    attached: 'Desde aquí solo se envía texto: no se ha enviado a {name}. Envía imágenes y archivos desde el teléfono',
    changed: 'Las personas de esta ventana acaban de cambiar. Vuelve a mirar: no se ha enviado',
    not_in_window: '{name} ya no está en esta ventana: no se ha enviado',
    ambiguous_name: 'En esta ventana hay dos personas llamadas {name}: no se ha enviado. Elige una en el teléfono',
    empty: 'Solo está el nombre: no se ha enviado nada a {name}. Añade un espacio y tu mensaje',
    too_long: 'Demasiado largo: no se ha enviado a {name}. Que no pase de 10 000 caracteres',
    unreachable: '{name} no puede recibir tus mensajes ahora: no ha llegado',
    limit: 'Demasiados mensajes hoy: no se ha enviado a {name}. Prueba mañana',
    failed: 'No se ha enviado a {name}. Envíalo de nuevo',
  },
}

/** One line of plain text: no line breaks, no control characters, at most `max` characters. */
const oneLine = (s: string, max: number) => {
  const all = [...s].map((c) => (/\p{Cc}/u.test(c) ? ' ' : c))
  return all.length > max ? `${all.slice(0, max).join('')}…` : all.join('')
}

/** The line shown in the window (the hook's `drop`). */
export function atNotice(lang: Lang, what: Outcome, name: string): string {
  return SAID[lang][what].replaceAll('{name}', () => oneLine(name, 40))
}

/** What the core answered to a line, or why there is no answer (src/link.ts `peopleAt`). */
export type AtAnswer =
  | { kind: 'reply'; reply: Record<string, unknown> }
  /** Nothing went out: the core is not there, or would not take the request at all. */
  | { kind: 'away' }
  /** It went out and no answer came, twice: sent or not, nobody here knows. */
  | { kind: 'unknown' }

const ERRORS = new Set<string>([
  'changed',
  'not_in_window',
  'ambiguous_name',
  'empty',
  'too_long',
  'unreachable',
  'limit',
  'failed',
])

/** What an answer means; `notice` is the core's own line (Chinese) where the window shows that. */
export function outcomeOf(a: AtAnswer): { what: Outcome; notice?: string } {
  if (a.kind === 'away') return { what: 'offline' }
  if (a.kind === 'unknown') return { what: 'unknown' }
  const r = a.reply
  const notice = typeof r.notice === 'string' && r.notice.trim() !== '' ? oneLine(r.notice.trim(), 200) : undefined
  if (typeof r.error === 'string') return { what: ERRORS.has(r.error) ? (r.error as Outcome) : 'failed', notice }
  if (r.drop === true && r.state === 'sent') return { what: 'sent' }
  if (r.drop === true && r.state === 'waiting') {
    if (r.why === undefined || r.why === null) return { what: 'waiting' }
    if (r.why === 'key_changed' || r.why === 'terms') return { what: r.why }
    return { what: 'kept', notice }
  }
  // "Not for a person": nothing was sent, and it was already taken for one here.
  if (r.drop === false) return { what: 'failed' }
  return { what: 'unknown' }
}

// ------------------------------------------------------------------ one press, one message

/** Sent, or saved to be sent: typed again it would go a second time. */
const KEPT: ReadonlySet<Outcome> = new Set(['sent', 'waiting', 'key_changed', 'terms', 'kept'])

/** After no answer, the same line typed again within this long is the same message. */
export const SAME_LINE_MS = 5 * 60_000

/** An id for one press of Enter: `at_` and 24 random characters (the core wants 16 or more). */
export function callId(rand: () => number): string {
  let s = 'at_'
  for (let i = 0; i < 24; i++) s += Math.floor(rand() * 36).toString(36)
  return s
}

export type AtDeps = {
  /** The words are theirs or kept for them: the composer need not hold them any longer. */
  kept?: (line: string) => void
  send: (line: string, contact_ref: string, call_id: string) => Promise<AtAnswer>
  lang: () => Promise<Lang>
  now: () => number
  rand: () => number
}

export class AtLines {
  private d: AtDeps
  /** Lines on their way: the same one pressed again gets the same answer, nothing more is sent. */
  private going = new Map<string, Promise<string>>()
  /** Lines no answer came for: typed again soon, they go with the same `call_id`. */
  private unsure = new Map<string, { call_id: string; at: number }>()
  /** The language as last found, for `fallback`, which waits for nothing. */
  private lang: Lang = 'en'

  constructor(d: AtDeps) {
    this.d = d
  }

  /** Sends the line to its person; what the window shows. */
  deliver(c: Claim): Promise<string> {
    const key = `${c.contact_ref ?? ''}\n${c.line}`
    const same = this.going.get(key)
    if (same) return same
    const p = this.run(c, key).finally(() => this.going.delete(key))
    this.going.set(key, p)
    return p
  }

  private async run(c: Claim, key: string): Promise<string> {
    const lang = this.d.lang().then(
      (l) => {
        this.lang = l
        return l
      },
      () => this.lang,
    )
    // Two people of that name: to neither (a guess could send it to the wrong one).
    if (c.contact_ref === undefined) return atNotice(await lang, 'ambiguous_name', c.name)
    // A picture would be left behind without a word: nothing goes.
    if (c.attached) return atNotice(await lang, 'attached', c.name)
    const now = this.d.now()
    for (const [k, v] of this.unsure) if (now - v.at > SAME_LINE_MS) this.unsure.delete(k)
    const call_id = this.unsure.get(key)?.call_id ?? callId(this.d.rand)
    // Until an answer says otherwise (also when this run is cut off in the middle).
    this.unsure.set(key, { call_id, at: now })
    const { what, notice } = outcomeOf(await this.d.send(c.line, c.contact_ref, call_id))
    if (what !== 'unknown') this.unsure.delete(key)
    if (KEPT.has(what)) this.d.kept?.(c.line)
    const l = await lang
    return l === 'zh' && notice ? notice : atNotice(l, what, c.name)
  }

  /** For the hook's `.catch`: it failed or ran out of time. Waits for nothing, throws nothing. */
  fallback(c: Claim): string {
    const started = this.unsure.has(`${c.contact_ref ?? ''}\n${c.line}`)
    return atNotice(this.lang, started ? 'unknown' : 'offline', c.name)
  }
}
