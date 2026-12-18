// Translations for the web-visitor notification e-mails and the unsubscribe page. Keys and placeholders must match across languages.
import type { MailLang } from '../templates.ts'
import type { WebMailKind } from '../web-templates.ts'

export interface One {
  subject: (o: string) => string
  body: (o: string, t: string | null) => string
  button?: string
}
export interface Strings extends Record<WebMailKind, One> {
  offOwner: (o: string) => string
  offAll: string
  footer: string
}

export const S: Record<MailLang, Strings> = {
  'zh-CN': {
    request: { subject: (o) => `${o}同意和你聊了`, body: (o) => `${o}同意了，点下面的链接接着聊。`, button: '去聊天' },
    reply: { subject: (o) => `${o}回复你了`, body: () => '有新回复，点下面的链接去看。', button: '去看' },
    ask_accepted: {
      subject: (o) => `${o}接受了你托付的事`,
      body: (o, t) => `${o}接受了${t ? `「${t}」` : '你托付的事'}，后面怎么做、怎么交，${o}会直接跟你说。`,
    },
    ask_declined: { subject: (o) => `${o}这次接不了`, body: (o, t) => `${o}这次接不了${t ? `「${t}」` : '你托付的事'}。` },
    broadcast: { subject: (o) => `${o}给你发了一条消息`, body: () => '点下面的链接去看。', button: '去看' },
    offOwner: (o) => `不想再收到${o}这边的邮件？退订`,
    offAll: '不再收 OpenPeas 的通知邮件',
    footer: '这封邮件由 OpenPeas 自动发出，不用回复。',
  },
  en: {
    request: { subject: (o) => `${o} said yes to chatting`, body: (o) => `${o} accepted your request. Use the link below to keep chatting.`, button: 'Open the chat' },
    reply: { subject: (o) => `${o} replied to you`, body: () => 'You have a new reply. Use the link below to read it.', button: 'Read it' },
    ask_accepted: {
      subject: (o) => `${o} took on your request`,
      body: (o, t) => `${o} took on ${t ? `“${t}”` : 'your request'}. ${o} will tell you directly how it goes and when it’s done.`,
    },
    ask_declined: { subject: (o) => `${o} can’t take this one`, body: (o, t) => `${o} can’t take on ${t ? `“${t}”` : 'your request'} this time.` },
    broadcast: { subject: (o) => `${o} sent you a message`, body: () => 'Use the link below to read it.', button: 'Read it' },
    offOwner: (o) => `Don’t want emails about ${o}? Unsubscribe`,
    offAll: 'Stop all OpenPeas notification emails',
    footer: 'This email was sent automatically by OpenPeas. No need to reply.',
  },
  ja: {
    request: { subject: (o) => `${o}さんがチャットを承認しました`, body: (o) => `${o}さんが承認しました。下のリンクから続きを話せます。`, button: 'チャットを開く' },
    reply: { subject: (o) => `${o}さんから返信がありました`, body: () => '新しい返信があります。下のリンクからご覧ください。', button: '見る' },
    ask_accepted: {
      subject: (o) => `${o}さんが依頼を引き受けました`,
      body: (o, t) => `${o}さんが${t ? `「${t}」` : '依頼'}を引き受けました。進め方や受け渡しは${o}さんから直接連絡があります。`,
    },
    ask_declined: { subject: (o) => `${o}さんは今回引き受けられません`, body: (o, t) => `${o}さんは今回${t ? `「${t}」` : '依頼'}を引き受けられません。` },
    broadcast: { subject: (o) => `${o}さんからメッセージが届きました`, body: () => '下のリンクからご覧ください。', button: '見る' },
    offOwner: (o) => `${o}さんに関するメールを受け取らない（配信停止）`,
    offAll: 'OpenPeas の通知メールをすべて停止',
    footer: 'このメールは OpenPeas から自動送信されています。返信は不要です。',
  },
  ko: {
    request: { subject: (o) => `${o} 님이 대화를 수락했습니다`, body: (o) => `${o} 님이 수락했습니다. 아래 링크에서 계속 대화하세요.`, button: '대화 열기' },
    reply: { subject: (o) => `${o} 님이 답장했습니다`, body: () => '새 답장이 있습니다. 아래 링크에서 확인하세요.', button: '보기' },
    ask_accepted: {
      subject: (o) => `${o} 님이 부탁한 일을 맡았습니다`,
      body: (o, t) => `${o} 님이 ${t ? `“${t}”` : '부탁한 일'}을(를) 맡았습니다. 진행과 전달은 ${o} 님이 직접 알려 드립니다.`,
    },
    ask_declined: { subject: (o) => `${o} 님이 이번에는 맡을 수 없습니다`, body: (o, t) => `${o} 님이 이번에는 ${t ? `“${t}”` : '부탁한 일'}을(를) 맡을 수 없습니다.` },
    broadcast: { subject: (o) => `${o} 님이 메시지를 보냈습니다`, body: () => '아래 링크에서 확인하세요.', button: '보기' },
    offOwner: (o) => `${o} 님 관련 메일을 그만 받으시겠어요? 수신 거부`,
    offAll: 'OpenPeas 알림 메일 모두 수신 거부',
    footer: '이 메일은 OpenPeas에서 자동으로 보냈습니다. 회신하지 않아도 됩니다.',
  },
  fr: {
    request: { subject: (o) => `${o} a accepté de discuter`, body: (o) => `${o} a accepté. Utilisez le lien ci-dessous pour continuer la discussion.`, button: 'Ouvrir la discussion' },
    reply: { subject: (o) => `${o} vous a répondu`, body: () => 'Vous avez une nouvelle réponse. Utilisez le lien ci-dessous pour la lire.', button: 'Lire' },
    ask_accepted: {
      subject: (o) => `${o} a accepté votre demande`,
      body: (o, t) => `${o} a accepté ${t ? `« ${t} »` : 'votre demande'}. ${o} vous dira directement comment ça avance.`,
    },
    ask_declined: { subject: (o) => `${o} ne peut pas cette fois`, body: (o, t) => `${o} ne peut pas prendre ${t ? `« ${t} »` : 'votre demande'} cette fois.` },
    broadcast: { subject: (o) => `${o} vous a envoyé un message`, body: () => 'Utilisez le lien ci-dessous pour le lire.', button: 'Lire' },
    offOwner: (o) => `Ne plus recevoir d’e-mails concernant ${o} ? Se désabonner`,
    offAll: 'Ne plus recevoir aucun e-mail de notification de OpenPeas',
    footer: 'Cet e-mail a été envoyé automatiquement par OpenPeas. Inutile d’y répondre.',
  },
  es: {
    request: { subject: (o) => `${o} aceptó hablar contigo`, body: (o) => `${o} aceptó. Usa el enlace de abajo para seguir la conversación.`, button: 'Abrir el chat' },
    reply: { subject: (o) => `${o} te respondió`, body: () => 'Tienes una respuesta nueva. Usa el enlace de abajo para leerla.', button: 'Leer' },
    ask_accepted: {
      subject: (o) => `${o} aceptó tu encargo`,
      body: (o, t) => `${o} aceptó ${t ? `«${t}»` : 'tu encargo'}. ${o} te contará directamente cómo va y cuándo estará.`,
    },
    ask_declined: { subject: (o) => `${o} no puede esta vez`, body: (o, t) => `${o} no puede aceptar ${t ? `«${t}»` : 'tu encargo'} esta vez.` },
    broadcast: { subject: (o) => `${o} te envió un mensaje`, body: () => 'Usa el enlace de abajo para leerlo.', button: 'Leer' },
    offOwner: (o) => `¿No quieres correos sobre ${o}? Darse de baja`,
    offAll: 'No recibir más correos de avisos de OpenPeas',
    footer: 'Este correo lo envió OpenPeas automáticamente. No hace falta responder.',
  },
}

/** The small page opened by the unsubscribe link in a mail (no script, one button; unsubscribing needs a click so mail clients that prefetch links don't unsubscribe people) */
export const P: Record<MailLang, { title: string; one: string; all: string; button: string; done: string; home: string }> = {
  'zh-CN': { title: '退订邮件', one: '不再收这个人那边的通知邮件。', all: '不再收 OpenPeas 的通知邮件。', button: '退订', done: '退订了，以后不发了。', home: '去 OpenPeas 看看' },
  en: { title: 'Unsubscribe', one: 'Stop notification emails about this person.', all: 'Stop all OpenPeas notification emails.', button: 'Unsubscribe', done: 'You’re unsubscribed.', home: 'Visit OpenPeas' },
  ja: { title: '配信停止', one: 'この人に関する通知メールを停止します。', all: 'OpenPeas の通知メールをすべて停止します。', button: '配信停止', done: '配信を停止しました。', home: 'OpenPeas を見る' },
  ko: { title: '수신 거부', one: '이 사람에 관한 알림 메일을 받지 않습니다.', all: 'OpenPeas 알림 메일을 모두 받지 않습니다.', button: '수신 거부', done: '수신 거부되었습니다.', home: 'OpenPeas 둘러보기' },
  fr: { title: 'Se désabonner', one: 'Ne plus recevoir d’e-mails concernant cette personne.', all: 'Ne plus recevoir aucun e-mail de notification de OpenPeas.', button: 'Se désabonner', done: 'Vous êtes désabonné.', home: 'Découvrir OpenPeas' },
  es: { title: 'Darse de baja', one: 'No recibir más correos sobre esta persona.', all: 'No recibir más correos de avisos de OpenPeas.', button: 'Darse de baja', done: 'Te diste de baja.', home: 'Ver OpenPeas' },
}
