// Translations for the contact-key reset and device-added e-mails. Keys and placeholders must match across languages.
import type { MailLang } from '../templates.ts'

export interface ResetStrings {
  codeSubject: string
  codeLead: string
  ttl: (m: number) => string
  codeIgnore: string
  subject: string
  lead: (device: string) => string
  when: string
  ifNotYou: string
  cancel: string
  footer: string
}

export const R: Record<MailLang, ResetStrings> = {
  'zh-CN': {
    codeSubject: 'CouchShip 验证码：重置联系人钥匙',
    codeLead: '你在重置 CouchShip 的联系人钥匙（旧手机不在了才需要）。验证码：',
    ttl: (m) => `${m} 分钟内有效。`,
    codeIgnore: '不是你本人操作的话，不要把验证码告诉任何人。',
    subject: '有人在重置你的 CouchShip 联系人钥匙',
    lead: (d) => (d ? `「${d}」刚刚开始重置你的联系人钥匙，24 小时后生效。` : '有一台设备刚刚开始重置你的联系人钥匙，24 小时后生效。'),
    when: '生效时间',
    ifNotYou: '生效以后，联系人那边会看到你换了钥匙。不是你在操作，就在任何一台登录着的设备上打开 CouchShip 取消，或者点下面的链接取消：',
    cancel: '取消重置',
    footer: '这封邮件由 CouchShip 自动发出，不用回复。',
  },
  en: {
    codeSubject: 'CouchShip code: reset your contacts key',
    codeLead: 'You’re resetting your CouchShip contacts key (only needed when your old phone is gone). Your code:',
    ttl: (m) => `It expires in ${m} minutes.`,
    codeIgnore: 'If this wasn’t you, don’t share this code with anyone.',
    subject: 'Someone is resetting your CouchShip contacts key',
    lead: (d) => (d ? `“${d}” just started resetting your contacts key. It takes effect in 24 hours.` : 'A device just started resetting your contacts key. It takes effect in 24 hours.'),
    when: 'Takes effect',
    ifNotYou: 'After that, your contacts will see that your key changed. If this wasn’t you, open CouchShip on any device you’re signed in on and cancel, or use this link:',
    cancel: 'Cancel the reset',
    footer: 'This email was sent automatically by CouchShip. No need to reply.',
  },
  ja: {
    codeSubject: 'CouchShip 確認コード：連絡先キーのリセット',
    codeLead: 'CouchShip の連絡先キーをリセットしようとしています（古いスマホがないときだけ必要です）。確認コード：',
    ttl: (m) => `${m} 分間有効です。`,
    codeIgnore: '心当たりがない場合は、このコードを誰にも教えないでください。',
    subject: 'CouchShip の連絡先キーがリセットされようとしています',
    lead: (d) => (d ? `「${d}」が連絡先キーのリセットを始めました。24 時間後に有効になります。` : 'あるデバイスが連絡先キーのリセットを始めました。24 時間後に有効になります。'),
    when: '有効になる日時',
    ifNotYou: '有効になると、連絡先にはキーが変わったことが表示されます。心当たりがなければ、ログイン中のどのデバイスでも CouchShip を開いて取り消すか、下のリンクから取り消してください：',
    cancel: 'リセットを取り消す',
    footer: 'このメールは CouchShip から自動送信されています。返信は不要です。',
  },
  ko: {
    codeSubject: 'CouchShip 인증 코드: 연락처 키 재설정',
    codeLead: 'CouchShip 연락처 키를 재설정하고 있습니다(이전 휴대폰이 없을 때만 필요). 인증 코드:',
    ttl: (m) => `${m}분 동안 유효합니다.`,
    codeIgnore: '본인이 아니라면 이 코드를 누구에게도 알려주지 마세요.',
    subject: '누군가 CouchShip 연락처 키를 재설정하고 있습니다',
    lead: (d) => (d ? `“${d}”에서 연락처 키 재설정을 시작했습니다. 24시간 후에 적용됩니다.` : '어떤 기기에서 연락처 키 재설정을 시작했습니다. 24시간 후에 적용됩니다.'),
    when: '적용 시각',
    ifNotYou: '적용되면 연락처에 키가 바뀌었다고 표시됩니다. 본인이 아니라면 로그인된 아무 기기에서 CouchShip을 열어 취소하거나 아래 링크로 취소하세요:',
    cancel: '재설정 취소',
    footer: '이 메일은 CouchShip에서 자동으로 보냈습니다. 회신하지 않아도 됩니다.',
  },
  fr: {
    codeSubject: 'Code CouchShip : réinitialiser votre clé de contacts',
    codeLead: 'Vous réinitialisez votre clé de contacts CouchShip (seulement si votre ancien téléphone n’est plus là). Votre code :',
    ttl: (m) => `Il expire dans ${m} minutes.`,
    codeIgnore: 'Si ce n’est pas vous, ne communiquez ce code à personne.',
    subject: 'Quelqu’un réinitialise votre clé de contacts CouchShip',
    lead: (d) => (d ? `« ${d} » vient de lancer la réinitialisation de votre clé de contacts. Elle prendra effet dans 24 heures.` : 'Un appareil vient de lancer la réinitialisation de votre clé de contacts. Elle prendra effet dans 24 heures.'),
    when: 'Prise d’effet',
    ifNotYou: 'Ensuite, vos contacts verront que votre clé a changé. Si ce n’est pas vous, ouvrez CouchShip sur n’importe quel appareil connecté pour annuler, ou utilisez ce lien :',
    cancel: 'Annuler la réinitialisation',
    footer: 'Cet e-mail a été envoyé automatiquement par CouchShip. Inutile d’y répondre.',
  },
  es: {
    codeSubject: 'Código de CouchShip: restablecer tu clave de contactos',
    codeLead: 'Estás restableciendo tu clave de contactos de CouchShip (solo hace falta si ya no tienes tu móvil anterior). Tu código:',
    ttl: (m) => `Caduca en ${m} minutos.`,
    codeIgnore: 'Si no fuiste tú, no compartas este código con nadie.',
    subject: 'Alguien está restableciendo tu clave de contactos de CouchShip',
    lead: (d) => (d ? `“${d}” acaba de empezar a restablecer tu clave de contactos. Se aplicará en 24 horas.` : 'Un dispositivo acaba de empezar a restablecer tu clave de contactos. Se aplicará en 24 horas.'),
    when: 'Se aplica',
    ifNotYou: 'Después, tus contactos verán que cambiaste de clave. Si no fuiste tú, abre CouchShip en cualquier dispositivo con sesión iniciada y cancélalo, o usa este enlace:',
    cancel: 'Cancelar el restablecimiento',
    footer: 'Este correo lo envió CouchShip automáticamente. No hace falta responder.',
  },
}

/** A new device appeared in the device list: same kind of mail as the login notice, but says "a new device was added". */
export const ADDED: Record<MailLang, { subject: string; lead: (d: string) => string; when: string; ifNotYou: string; footer: string }> = {
  'zh-CN': {
    subject: '你的 CouchShip 账号多了一台设备',
    lead: (d) => `你的 CouchShip 账号多了一台能收联系人消息的设备：「${d}」。`,
    when: '时间',
    ifNotYou: '是你自己加的就不用管。不是你加的，请在 CouchShip「我的」里移除这台设备，并重新登录。',
    footer: '这封邮件由 CouchShip 自动发出，不用回复。',
  },
  en: {
    subject: 'A device was added to your CouchShip account',
    lead: (d) => `A device that can receive messages from your contacts was added to your CouchShip account: “${d}”.`,
    when: 'Time',
    ifNotYou: 'If you added it, there’s nothing to do. If you didn’t, remove this device under Me in CouchShip and sign in again.',
    footer: 'This email was sent automatically by CouchShip. No need to reply.',
  },
  ja: {
    subject: 'CouchShip アカウントにデバイスが追加されました',
    lead: (d) => `CouchShip アカウントに、連絡先からのメッセージを受け取れるデバイス「${d}」が追加されました。`,
    when: '日時',
    ifNotYou: 'ご自身で追加した場合は何もする必要はありません。心当たりがなければ、CouchShip の「自分」でこのデバイスを削除し、もう一度ログインしてください。',
    footer: 'このメールは CouchShip から自動送信されています。返信は不要です。',
  },
  ko: {
    subject: 'CouchShip 계정에 기기가 추가되었습니다',
    lead: (d) => `CouchShip 계정에 연락처의 메시지를 받을 수 있는 기기 “${d}”이(가) 추가되었습니다.`,
    when: '시각',
    ifNotYou: '직접 추가했다면 아무것도 하지 않아도 됩니다. 본인이 아니라면 CouchShip의 “나”에서 이 기기를 삭제하고 다시 로그인하세요.',
    footer: '이 메일은 CouchShip에서 자동으로 보냈습니다. 회신하지 않아도 됩니다.',
  },
  fr: {
    subject: 'Un appareil a été ajouté à votre compte CouchShip',
    lead: (d) => `Un appareil pouvant recevoir les messages de vos contacts a été ajouté à votre compte CouchShip : « ${d} ».`,
    when: 'Date',
    ifNotYou: 'Si c’est vous, rien à faire. Sinon, retirez cet appareil dans Moi sur CouchShip et reconnectez-vous.',
    footer: 'Cet e-mail a été envoyé automatiquement par CouchShip. Inutile d’y répondre.',
  },
  es: {
    subject: 'Se añadió un dispositivo a tu cuenta de CouchShip',
    lead: (d) => `Se añadió a tu cuenta de CouchShip un dispositivo que puede recibir mensajes de tus contactos: “${d}”.`,
    when: 'Hora',
    ifNotYou: 'Si lo añadiste tú, no tienes que hacer nada. Si no, quita este dispositivo en Yo dentro de CouchShip y vuelve a iniciar sesión.',
    footer: 'Este correo lo envió CouchShip automáticamente. No hace falta responder.',
  },
}
