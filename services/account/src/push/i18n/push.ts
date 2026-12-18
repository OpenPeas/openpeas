// Translations for push notifications. Keys and placeholders must match across languages.
import type { PushKind } from '../push.ts'


// Push text: one fixed sentence per kind. No project names, tool names, commands, file names or counts.
// Only need_you has a placeholder, {n} (the count). The login notice only says there is a new login on the account,
// without device model or login method. For need_you in English, `one` is used when the count is 1. French and Spanish
// write "N items" as "label: number" so they need no plural forms.
// contact_request's `accepted` is the "the other person said yes" sentence (used when args.v = accepted).
export type Line = { body: string; one?: string; accepted?: string }
export const TEXT: Record<string, Record<PushKind, Line>> = {
  'zh-CN': {
    need_you: { body: '有 {n} 件事等你' },
    result: { body: '有个任务有结果了' },
    reminder: { body: '有个任务好一阵没有动静了' },
    login_notice: { body: '你的账号有新的登录' },
    quota_low: { body: '额度快用完了' },
    people_msg: { body: '你有一条新消息' },
    contact_request: { body: '有人想加你为联系人', accepted: '对方同意了' },
    people_decide: { body: '有件事等你定' },
    people_event: { body: '有件事有新进展' },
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
    need_you: { body: 'En attente de vous\u00a0: {n}' },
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


/**
 * Result / reminder lines that say which task: used when the computer supplied a task name and this phone may see plain text
 * (server switch on, and the phone's own "show task names and commands" setting on); {task} is the task name. Otherwise the
 * generic line above is used. Only exists when the account service talks to Apple directly; the push relay only knows the
 * fixed sentences (services/push-relay/src/texts.ts), so what goes to the relay is always the generic line.
 */
export const NAMED: Record<string, Record<'result' | 'reminder', string>> = {
  'zh-CN': { result: '「{task}」有结果了', reminder: '「{task}」好一阵没有动静了' },
  en: { result: '“{task}” has results', reminder: '“{task}” has been quiet for a while' },
  ja: { result: '「{task}」の結果が出ました', reminder: '「{task}」はしばらく動きがありません' },
  ko: { result: '"{task}" 작업의 결과가 나왔습니다', reminder: '"{task}" 작업이 한동안 움직임이 없습니다' },
  fr: { result: 'Des résultats pour «\u00a0{task}\u00a0»', reminder: '«\u00a0{task}\u00a0» est silencieuse depuis un moment' },
  es: { result: 'Hay resultados de “{task}”', reminder: '“{task}” lleva un rato sin actividad' },
}
