// The line a window shows when a phone or the Mac picked this task's model and effort but the
// window's own setting does not show it:
// a terminal window, where `/model` would wait for a key press and save the model as the global
// default, and a desktop app window where switching it did not take. Shown
// as this plugin's status line under the prompt (`$.ui.status`), gone once the pick is dropped.
// Plain words: what happened to which task, and that the window's own
// setting was left alone, so the model it shows is not what is used.

/**
 * Whether a desktop app window is switched itself to the pick (`/model`, `/effort`, this session
 * only). Each switch leaves its lines in the conversation:
 * false keeps the window as it is and only notes it, as in a terminal window. The environment
 * variable COUCHSHIP_DESKTOP_SWITCH=0 does the same for one window (tests, trying it out).
 */
export const SWITCH_DESKTOP = true

/** The languages CouchShip's screens are written in. */
export type Lang = 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'es'

/** A language tag (`zh_CN.UTF-8`, `zh-Hans-CN`, `fr`) to one of ours; English when none fits. */
export function langOf(tag: string | undefined): Lang {
  const t = (tag ?? '').trim().toLowerCase()
  for (const l of ['zh', 'ja', 'ko', 'fr', 'es'] as const)
    if (t === l || t.startsWith(`${l}_`) || t.startsWith(`${l}-`)) return l
  return 'en'
}

/** The first language in `defaults read -g AppleLanguages`'s answer (`(\n    "zh-Hans-CN",\n …)`). */
export function firstAppleLanguage(out: string): string | undefined {
  return out.match(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?\s*[,)]/)?.[1]
}

/**
 * A model's name for people from its id, as the phone writes one it has no label for
 * (`claude-opus-5-5` → `Opus 5.5`, `claude-fable-5-2[1m]` → `Fable 5.2`); the id itself when it
 * is not one of Claude's.
 */
export function modelName(id: string): string {
  const bare = id.replace(/\[[^\]]*\]$/, '')
  const m = bare.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/)
  if (!m?.[1]) return bare
  const name = m[1].charAt(0).toUpperCase() + m[1].slice(1)
  return m[3] ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`
}

/** An effort level as the phone and the Mac write it (`Max`, `XHigh`). */
export function effortName(e: string): string {
  return e === 'xhigh' ? 'XHigh' : e.charAt(0).toUpperCase() + e.slice(1)
}

const LINES: Record<Lang, { both: string; model: string }> = {
  zh: {
    both: '这个任务在 OpenPeas 里换成了 {model} · 思考深度 {effort}，窗口自己的设置没动', // zh-ok: localized text
    model: '这个任务在 OpenPeas 里换成了 {model}，窗口自己的设置没动', // zh-ok: localized text
  },
  en: {
    both: 'OpenPeas switched this task to {model} · effort {effort}; this window’s own setting is unchanged',
    model: 'OpenPeas switched this task to {model}; this window’s own setting is unchanged',
  },
  ja: {
    both: 'このタスクは OpenPeas で {model} · 思考の深さ {effort} に変更しました。ウィンドウ自体の設定はそのままです', // zh-ok: localized text
    model: 'このタスクは OpenPeas で {model} に変更しました。ウィンドウ自体の設定はそのままです', // zh-ok: localized text
  },
  ko: {
    both: '이 작업은 OpenPeas에서 {model} · 생각 깊이 {effort}(으)로 바꿨습니다. 창 자체 설정은 그대로입니다',
    model: '이 작업은 OpenPeas에서 {model}(으)로 바꿨습니다. 창 자체 설정은 그대로입니다',
  },
  fr: {
    both: 'OpenPeas a passé cette tâche à {model} · réflexion {effort} ; le réglage propre à cette fenêtre reste inchangé',
    model: 'OpenPeas a passé cette tâche à {model} ; le réglage propre à cette fenêtre reste inchangé',
  },
  es: {
    both: 'OpenPeas cambió esta tarea a {model} · razonamiento {effort}; el ajuste propio de esta ventana no cambia',
    model: 'OpenPeas cambió esta tarea a {model}; el ajuste propio de esta ventana no cambia',
  },
}

/** Every language's lines, for the check that each has both (switched.nodetest.ts). */
export const SWITCHED_LINES = LINES

/** The line for a pick, or undefined when it names nothing. */
export function switchedLine(
  lang: Lang,
  pick: { model?: string; effort?: string },
  ownModel?: string,
): string | undefined {
  const id = pick.model ?? ownModel
  if (!id) return undefined
  const l = LINES[lang]
  const model = modelName(id)
  return pick.effort
    ? l.both.replace('{model}', model).replace('{effort}', effortName(pick.effort))
    : l.model.replace('{model}', model)
}
