// Translations for the page shell around clone-made pages. Keys and placeholders must match across languages.
import type { MailLang } from '../../mail/templates.ts'

export interface Words {
  tip: string
  /** 署名下面那行小字 */
  note: string
  /** 署名和下面几句里 {o} 是主人的名字 */
  by: string
  report: string
  blocked: string
  shotOnly: string
  noShot: string
  expired: string
  deleted: string
  taken_down: string
  chat: string
  make: string
}

export const W: Record<MailLang, Words> = {
  'zh-CN': {
    tip: '这是 AI 做的页面，别在里面填密码',
    note: '这是 AI 做的，别在里面填真实信息',
    by: '{o}的分身用 OpenPeas 做的',
    report: '举报',
    blocked: '这个页面想跳到别的网站，已经拦下了',
    shotOnly: '现在只能看截图，点不了',
    noShot: '现在打不开这一页',
    expired: '这个已经收起来了',
    deleted: '这一页已经删掉了',
    taken_down: '这一页已经撤下了',
    chat: '和{o}的分身聊聊',
    make: '用 OpenPeas，也做一个你自己的分身',
  },
  en: {
    tip: 'This page was made by AI. Don’t enter passwords here.',
    note: 'Made by AI. Don’t enter real personal info.',
    by: 'Made by {o}’s clone with OpenPeas',
    report: 'Report',
    blocked: 'This page tried to open another website, so we stopped it.',
    shotOnly: 'Only a screenshot is available right now.',
    noShot: 'This page can’t be opened right now.',
    expired: 'This page is no longer up',
    deleted: 'This page has been deleted',
    taken_down: 'This page has been taken down',
    chat: 'Chat with {o}’s clone',
    make: 'Make your own clone with OpenPeas',
  },
  ja: {
    tip: 'AI が作ったページです。パスワードは入力しないでください。',
    note: 'AI が作ったものです。本当の個人情報は入力しないでください。',
    by: '{o}さんの分身が OpenPeas で作りました',
    report: '報告',
    blocked: 'このページが別のサイトへ移動しようとしたため、止めました。',
    shotOnly: '今はスクリーンショットだけ見られます。',
    noShot: '今はこのページを開けません。',
    expired: 'このページは公開を終了しました',
    deleted: 'このページは削除されました',
    taken_down: 'このページは取り下げられました',
    chat: '{o}さんの分身と話す',
    make: 'OpenPeas であなたの分身も作る',
  },
  ko: {
    tip: 'AI가 만든 페이지입니다. 비밀번호를 입력하지 마세요.',
    note: 'AI가 만든 것입니다. 실제 개인정보를 입력하지 마세요.',
    by: '{o} 님의 분신이 OpenPeas으로 만들었습니다',
    report: '신고',
    blocked: '이 페이지가 다른 사이트로 이동하려고 해서 막았습니다.',
    shotOnly: '지금은 스크린샷만 볼 수 있습니다.',
    noShot: '지금은 이 페이지를 열 수 없습니다.',
    expired: '이 페이지는 공개가 끝났습니다',
    deleted: '이 페이지는 삭제되었습니다',
    taken_down: '이 페이지는 내려졌습니다',
    chat: '{o} 님의 분신과 대화하기',
    make: 'OpenPeas으로 내 분신도 만들기',
  },
  fr: {
    tip: 'Page créée par une IA. N’y saisissez aucun mot de passe.',
    note: 'Créé par une IA. N’y saisissez pas de vraies informations personnelles.',
    by: 'Créé par le clone de {o} avec OpenPeas',
    report: 'Signaler',
    blocked: 'Cette page a tenté d’ouvrir un autre site. Nous l’avons bloquée.',
    shotOnly: 'Seule une capture d’écran est disponible pour le moment.',
    noShot: 'Cette page ne peut pas être ouverte pour le moment.',
    expired: 'Cette page n’est plus disponible',
    deleted: 'Cette page a été supprimée',
    taken_down: 'Cette page a été retirée',
    chat: 'Discuter avec le clone de {o}',
    make: 'Créez aussi votre clone avec OpenPeas',
  },
  es: {
    tip: 'Página hecha por una IA. No escribas contraseñas aquí.',
    note: 'Hecho por una IA. No escribas datos personales reales.',
    by: 'Hecho por el clon de {o} con OpenPeas',
    report: 'Denunciar',
    blocked: 'Esta página intentó abrir otro sitio y la detuvimos.',
    shotOnly: 'Por ahora solo se puede ver una captura.',
    noShot: 'Esta página no se puede abrir ahora.',
    expired: 'Esta página ya no está disponible',
    deleted: 'Esta página se ha eliminado',
    taken_down: 'Esta página se ha retirado',
    chat: 'Habla con el clon de {o}',
    make: 'Crea también tu clon con OpenPeas',
  },
}
