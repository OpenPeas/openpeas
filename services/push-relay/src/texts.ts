// Fixed texts for regular pushes (also used for the Live Activity alert, which reuses need_you). Must match the
// table in services/account/src/push/push.ts word for word; the account service's push-relay test compares every
// kind in every language, so change both together.
// The relay only knows kind codes; the server cannot supply any other text. No external dependencies (the
// account service's tests import this file directly).
// The last four kinds belong to contacts: the push carries only this default line, and the phone fetches the
// mailbox entry and swaps in the real text after decrypting it.

export const PUSH_KINDS = [
  'need_you',
  'result',
  'reminder',
  'login_notice',
  'quota_low',
  'people_msg',
  'contact_request',
  'people_decide',
  'people_event',
] as const
export type PushKind = (typeof PUSH_KINDS)[number]
/** The four contact kinds: iOS sends mutable-content (the notification extension fetches the mailbox entry and swaps the text); may carry the mailbox sequence number `seq` and the task's ask_ref */
export const PEOPLE_KINDS: readonly PushKind[] = ['people_msg', 'contact_request', 'people_decide', 'people_event']
export const LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'] as const

// accepted: the alternate line for contact_request ("the other side accepted")
type Line = { body: string; one?: string; accepted?: string }
const TEXT: Record<string, Record<PushKind, Line>> = {
  'zh-CN': {
    need_you: { body: '有 {n} 件事等你' }, // zh-ok: zh-CN push text
    result: { body: '有个任务有结果了' }, // zh-ok: zh-CN push text
    reminder: { body: '有个任务好一阵没有动静了' }, // zh-ok: zh-CN push text
    login_notice: { body: '你的账号有新的登录' }, // zh-ok: zh-CN push text
    quota_low: { body: '额度快用完了' }, // zh-ok: zh-CN push text
    people_msg: { body: '你有一条新消息' }, // zh-ok: zh-CN push text
    contact_request: { body: '有人想加你为联系人', accepted: '对方同意了' }, // zh-ok: zh-CN push text
    people_decide: { body: '有件事等你定' }, // zh-ok: zh-CN push text
    people_event: { body: '有件事有新进展' }, // zh-ok: zh-CN push text
  },
  en: {
    need_you: { body: '{n} things need you', one: '1 thing needs you' },
    result: { body: 'A task has results' },
    reminder: { body: 'A task has been quiet for a while' },
    login_notice: { body: 'New sign-in to your account' },
    quota_low: { body: 'Usage limit almost reached' },
    people_msg: { body: 'You have a new message' },
    contact_request: { body: 'Someone wants to add you as a contact', accepted: 'Your contact request was accepted' },
    people_decide: { body: 'Something needs your decision' },
    people_event: { body: 'There’s an update on something' },
  },
  ja: {
    need_you: { body: '確認待ちが {n} 件あります' },
    result: { body: '結果が出たタスクがあります' },
    reminder: { body: 'しばらく動きのないタスクがあります' },
    login_notice: { body: 'アカウントに新しいログインがありました' },
    quota_low: { body: '利用枠の残りが少なくなっています' },
    people_msg: { body: '新しいメッセージがあります' },
    contact_request: { body: 'あなたを連絡先に追加したい人がいます', accepted: '連絡先の追加が承認されました' },
    people_decide: { body: '決めてほしいことがあります' },
    people_event: { body: '新しい動きがあります' },
  },
  ko: {
    need_you: { body: '{n}건이 기다리고 있습니다' },
    result: { body: '결과가 나온 작업이 있습니다' },
    reminder: { body: '한동안 움직임이 없는 작업이 있습니다' },
    login_notice: { body: '계정에 새 로그인이 있습니다' },
    quota_low: { body: '사용 한도가 거의 다 찼습니다' },
    people_msg: { body: '새 메시지가 있습니다' },
    contact_request: { body: '누군가 회원님을 연락처에 추가하려고 합니다', accepted: '연락처 추가 요청이 수락되었습니다' },
    people_decide: { body: '결정이 필요한 일이 있습니다' },
    people_event: { body: '새로운 진행 상황이 있습니다' },
  },
  fr: {
    need_you: { body: 'En attente de vous : {n}' },
    result: { body: 'Une tâche a des résultats' },
    reminder: { body: 'Une tâche est silencieuse depuis un moment' },
    login_notice: { body: 'Nouvelle connexion à votre compte' },
    quota_low: { body: 'Limite d’utilisation bientôt atteinte' },
    people_msg: { body: 'Vous avez un nouveau message' },
    contact_request: { body: 'Quelqu’un souhaite vous ajouter à ses contacts', accepted: 'Votre demande de contact a été acceptée' },
    people_decide: { body: 'Une décision vous attend' },
    people_event: { body: 'Du nouveau sur une demande' },
  },
  es: {
    need_you: { body: 'Te esperan: {n}' },
    result: { body: 'Una tarea tiene resultados' },
    reminder: { body: 'Una tarea lleva un rato sin actividad' },
    login_notice: { body: 'Nuevo inicio de sesión en tu cuenta' },
    quota_low: { body: 'Límite de uso casi alcanzado' },
    people_msg: { body: 'Tienes un mensaje nuevo' },
    contact_request: { body: 'Alguien quiere agregarte como contacto', accepted: 'Tu solicitud de contacto fue aceptada' },
    people_decide: { body: 'Hay algo que debes decidir' },
    people_event: { body: 'Hay novedades sobre algo' },
  },
}
const TITLE = 'CouchShip'

/**
 * Fixed sentences. `n` is only for need_you (an integer from 1 to 99, already validated by the route); `variant` is
 * only for contact_request (accepted: "the other side accepted"). Unknown languages fall back to English.
 */
export function relayPushText(
  lang: string,
  kind: PushKind,
  n?: number,
  variant?: 'accepted',
): { title: string; body: string } {
  const line = (TEXT[lang] ?? TEXT.en)[kind]
  if (kind === 'contact_request' && variant === 'accepted' && line.accepted) return { title: TITLE, body: line.accepted }
  if (kind !== 'need_you') return { title: TITLE, body: line.body }
  const s = n === undefined ? '' : String(n)
  return { title: TITLE, body: s === '1' && line.one ? line.one : line.body.replace('{n}', s) }
}
