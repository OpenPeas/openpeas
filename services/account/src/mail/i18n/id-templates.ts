// Translations for the short-ID e-mails. Keys and placeholders must match across languages.
import type { MailLang } from '../templates.ts'

export interface IdStrings {
  codeSubject: string
  codeLead: string
  ttl: (min: number) => string
  codeIgnore: string
  reclaimSubject: string
  reclaimLead: (url: string) => string
  reclaimWhat: string
  reclaimKeep: string
  recCodeSubject: string
  recCodeLead: (name: string) => string
  recCodeWarn: string
  recSubject: string
  recLead: (name: string) => string
  recWhen: string
  recIfNotYou: string
  recCancel: string
  footer: string
}

export const S: Record<MailLang, IdStrings> = {
  'zh-CN': {
    codeSubject: 'CouchShip 验证码',
    codeLead: '你在领一个 CouchShip 的 ID。验证码：',
    ttl: (m) => `${m} 分钟内有效。`,
    codeIgnore: '不是你本人操作的话，不用理会这封邮件。',
    reclaimSubject: '你的 CouchShip ID 30 天后会收回',
    reclaimLead: (url) => `你的 ID ${url} 领了以后一直没用过。`,
    reclaimWhat: '30 天以后还没用，我们会把它收回，别人就能领了。',
    reclaimKeep: '想留着的话，打开 CouchShip 就行。',
    recCodeSubject: 'CouchShip 验证码',
    recCodeLead: (name) => `你在拿回 CouchShip ID「${name}」。验证码：`,
    recCodeWarn: '不是你本人操作的话，说明有人知道你的邮箱和这个 ID。不用理会这封信，没有验证码就拿不走；最好改一下邮箱密码。',
    recSubject: '有人在拿回你的 CouchShip ID',
    recLead: (name) => `有人用这个邮箱拿回 ID「${name}」，24 小时后生效。生效以后这个 ID 换到新手机上，联系人会看到要确认是你本人。`,
    recWhen: '生效时间',
    recIfNotYou: '不是你本人的话，点下面的链接取消，什么都不会变：',
    recCancel: '取消拿回',
    footer: '这封邮件由 CouchShip 自动发出，不用回复。',
  },
  en: {
    codeSubject: 'Your CouchShip code',
    codeLead: "You're claiming a CouchShip ID. Your code:",
    ttl: (m) => `It's valid for ${m} minutes.`,
    codeIgnore: "If this wasn't you, you can ignore this email.",
    reclaimSubject: 'Your CouchShip ID will be released in 30 days',
    reclaimLead: (url) => `You claimed the ID ${url} but haven't used it yet.`,
    reclaimWhat: "If it's still unused in 30 days, we'll release it so someone else can claim it.",
    reclaimKeep: 'To keep it, just open CouchShip.',
    recCodeSubject: 'Your CouchShip code',
    recCodeLead: (name) => `You're getting the CouchShip ID "${name}" back. Your code:`,
    recCodeWarn: "If this wasn't you, someone knows your email and this ID. Ignore this email: without the code they can't take it. Consider changing your email password.",
    recSubject: 'Someone is getting your CouchShip ID back',
    recLead: (name) => `Someone used this email to get the ID "${name}" back. It takes effect in 24 hours: the ID moves to a new phone, and your contacts will be asked to confirm it's really you.`,
    recWhen: 'Takes effect',
    recIfNotYou: "If this wasn't you, cancel it with the link below and nothing changes:",
    recCancel: 'Cancel',
    footer: 'This email was sent automatically by CouchShip. No need to reply.',
  },
  ja: {
    codeSubject: 'CouchShip の確認コード',
    codeLead: 'CouchShip の ID を取得しようとしています。確認コード：',
    ttl: (m) => `${m} 分間有効です。`,
    codeIgnore: '心当たりがなければ、このメールは無視してください。',
    reclaimSubject: 'CouchShip の ID は 30 日後に解放されます',
    reclaimLead: (url) => `ID ${url} は取得後まだ一度も使われていません。`,
    reclaimWhat: '30 日後も使われていなければ解放し、ほかの人が取得できるようになります。',
    reclaimKeep: '残したい場合は CouchShip を開くだけで大丈夫です。',
    recCodeSubject: 'CouchShip の確認コード',
    recCodeLead: (name) => `CouchShip の ID「${name}」を取り戻そうとしています。確認コード：`,
    recCodeWarn: '心当たりがなければ、誰かがあなたのメールアドレスとこの ID を知っています。このメールは無視してください。コードがなければ取られません。メールのパスワードを変えておくと安心です。',
    recSubject: 'CouchShip の ID を取り戻す手続きが始まりました',
    recLead: (name) => `このメールアドレスで ID「${name}」を取り戻す手続きが始まりました。24 時間後に有効になり、ID は新しいスマホに移ります。連絡先には本人かどうかの確認が表示されます。`,
    recWhen: '有効になる日時',
    recIfNotYou: '心当たりがなければ、下のリンクから取り消してください。何も変わりません：',
    recCancel: '取り消す',
    footer: 'このメールは CouchShip から自動で送信されています。返信は不要です。',
  },
  ko: {
    codeSubject: 'CouchShip 인증 코드',
    codeLead: 'CouchShip ID를 받으려고 합니다. 인증 코드:',
    ttl: (m) => `${m}분 동안 유효합니다.`,
    codeIgnore: '본인이 요청하지 않았다면 이 메일은 무시하셔도 됩니다.',
    reclaimSubject: 'CouchShip ID가 30일 후 회수됩니다',
    reclaimLead: (url) => `ID ${url}을(를) 받은 뒤 아직 한 번도 사용하지 않았습니다.`,
    reclaimWhat: '30일 후에도 사용하지 않으면 회수해서 다른 사람이 받을 수 있게 됩니다.',
    reclaimKeep: '계속 쓰려면 CouchShip을 열기만 하면 됩니다.',
    recCodeSubject: 'CouchShip 인증 코드',
    recCodeLead: (name) => `CouchShip ID "${name}"을(를) 되찾으려고 합니다. 인증 코드:`,
    recCodeWarn: '본인이 아니라면 누군가 이메일과 이 ID를 알고 있다는 뜻입니다. 이 메일은 무시하세요. 코드 없이는 가져갈 수 없습니다. 이메일 비밀번호를 바꾸는 것이 좋습니다.',
    recSubject: '누군가 CouchShip ID를 되찾고 있습니다',
    recLead: (name) => `이 이메일로 ID "${name}"을(를) 되찾는 중입니다. 24시간 후에 적용되며, ID가 새 휴대폰으로 옮겨지고 연락처에는 본인인지 확인해 달라는 안내가 표시됩니다.`,
    recWhen: '적용 시각',
    recIfNotYou: '본인이 아니라면 아래 링크로 취소하세요. 아무것도 바뀌지 않습니다:',
    recCancel: '취소하기',
    footer: '이 메일은 CouchShip에서 자동으로 보낸 메일입니다. 회신하지 않으셔도 됩니다.',
  },
  fr: {
    codeSubject: 'Votre code CouchShip',
    codeLead: 'Vous réservez un identifiant CouchShip. Votre code :',
    ttl: (m) => `Il est valable ${m} minutes.`,
    codeIgnore: "Si ce n'est pas vous, ignorez cet e-mail.",
    reclaimSubject: 'Votre identifiant CouchShip sera libéré dans 30 jours',
    reclaimLead: (url) => `Vous avez réservé l'identifiant ${url}, mais vous ne l'avez pas encore utilisé.`,
    reclaimWhat: "S'il n'est toujours pas utilisé dans 30 jours, nous le libérerons pour que quelqu'un d'autre puisse le prendre.",
    reclaimKeep: 'Pour le garder, il suffit d’ouvrir CouchShip.',
    recCodeSubject: 'Votre code CouchShip',
    recCodeLead: (name) => `Vous récupérez l’identifiant CouchShip « ${name} ». Votre code :`,
    recCodeWarn: 'Si ce n’est pas vous, quelqu’un connaît votre adresse et cet identifiant. Ignorez cet e-mail : sans le code, il ne peut pas le prendre. Changez de préférence le mot de passe de votre messagerie.',
    recSubject: 'Quelqu’un récupère votre identifiant CouchShip',
    recLead: (name) => `Quelqu’un a utilisé cette adresse pour récupérer l’identifiant « ${name} ». Cela prendra effet dans 24 heures : l’identifiant passera sur un nouveau téléphone, et vos contacts devront confirmer que c’est bien vous.`,
    recWhen: 'Prend effet',
    recIfNotYou: 'Si ce n’est pas vous, annulez avec le lien ci-dessous et rien ne changera :',
    recCancel: 'Annuler',
    footer: 'Cet e-mail a été envoyé automatiquement par CouchShip. Inutile d’y répondre.',
  },
  es: {
    codeSubject: 'Tu código de CouchShip',
    codeLead: 'Estás reservando un ID de CouchShip. Tu código:',
    ttl: (m) => `Es válido durante ${m} minutos.`,
    codeIgnore: 'Si no fuiste tú, puedes ignorar este correo.',
    reclaimSubject: 'Tu ID de CouchShip se liberará en 30 días',
    reclaimLead: (url) => `Reservaste el ID ${url}, pero todavía no lo has usado.`,
    reclaimWhat: 'Si en 30 días sigue sin usarse, lo liberaremos para que otra persona pueda reservarlo.',
    reclaimKeep: 'Para conservarlo, basta con abrir CouchShip.',
    recCodeSubject: 'Tu código de CouchShip',
    recCodeLead: (name) => `Estás recuperando el ID de CouchShip «${name}». Tu código:`,
    recCodeWarn: 'Si no fuiste tú, alguien conoce tu correo y este ID. Ignora este correo: sin el código no puede quitártelo. Conviene cambiar la contraseña de tu correo.',
    recSubject: 'Alguien está recuperando tu ID de CouchShip',
    recLead: (name) => `Alguien usó este correo para recuperar el ID «${name}». Se aplicará en 24 horas: el ID pasará a un teléfono nuevo y tus contactos tendrán que confirmar que eres tú.`,
    recWhen: 'Se aplica',
    recIfNotYou: 'Si no fuiste tú, cancélalo con el enlace de abajo y no cambiará nada:',
    recCancel: 'Cancelar',
    footer: 'CouchShip envió este correo automáticamente. No hace falta responder.',
  },
}
