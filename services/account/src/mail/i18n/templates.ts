// Translations for the verification-code, login-notice and download e-mails. Keys and placeholders must match across languages.
import type { LoginMethod, MailLang } from '../templates.ts'

export interface Strings {
  codeSubject: string
  signupLead: string
  resetLead: string
  linkLead: string
  codeLabel: string
  ttl: (min: number) => string
  signupIgnore: string
  resetIgnore: string
  noticeSubject: string
  verifySubject: string
  verifyLead: string
  verifyIgnore: string
  noticeLead: (model: string, method: string | null) => string
  noticeWhen: string
  noticeIfNotYou: string
  noticePassword: string
  method: Record<LoginMethod, string>
  footer: string
}

export const S: Record<MailLang, Strings> = {
  'zh-CN': {
    linkLead: '你在给 CouchShip 账号关联这个邮箱，以后也能用它和新密码登录。验证码：',
    verifySubject: 'CouchShip 核实码',
    verifyLead: '有人来信要我们导出或删除你的 CouchShip 账号数据。是你本人的话，把下面的核实码回复给我们：',
    verifyIgnore: '不是你的话，不用理会这封邮件，我们不会处理。',
    codeSubject: 'CouchShip 验证码',
    signupLead: '你在注册 CouchShip。验证码：',
    resetLead: '这个邮箱已经注册过，输入验证码会把密码改成你刚设的。验证码：',
    codeLabel: '验证码',
    ttl: (m) => `${m} 分钟内有效。`,
    signupIgnore: '不是你本人操作的话，不用理会这封邮件。',
    resetIgnore: '不是你本人操作的话，不要把验证码告诉任何人，你的密码不会变。',
    noticeSubject: '你的 CouchShip 账号有新的登录',
    noticeLead: (model, method) =>
      method ? `${model} 刚刚用${method}登录了你的账号。` : `${model} 刚刚登录了你的账号。`,
    noticeWhen: '时间',
    noticeIfNotYou: '不是你在登录，就在 CouchShip 里点「不是我，移除」，它会从账号里拿掉。',
    noticePassword: '再去「我的 › 账号」改一下密码。',
    method: { apple: ' Apple ', google: ' Google ', email: '邮箱' },
    footer: '这封邮件由 CouchShip 自动发出，不用回复。',
  },
  en: {
    linkLead: 'You’re adding this email to your CouchShip account so you can also sign in with it. Your code:',
    verifySubject: 'Your CouchShip verification code',
    verifyLead:
      'Someone asked us to export or delete the data in your CouchShip account. If that was you, reply to us with this code:',
    verifyIgnore: 'If it wasn’t you, ignore this email and we won’t do anything.',
    codeSubject: 'Your CouchShip code',
    signupLead: "You're signing up for CouchShip. Your code:",
    resetLead:
      'This email is already registered. Entering the code will change your password to the one you just set. Your code:',
    codeLabel: 'Code',
    ttl: (m) => `It's valid for ${m} minutes.`,
    signupIgnore: "If this wasn't you, you can ignore this email.",
    resetIgnore: "If this wasn't you, don't share the code with anyone. Your password stays the same.",
    noticeSubject: 'New sign-in to your CouchShip account',
    noticeLead: (model, method) =>
      method ? `${model} just signed in to your account with ${method}.` : `${model} just signed in to your account.`,
    noticeWhen: 'Time',
    noticeIfNotYou: 'If this wasn’t you, tap “Not me, remove” in CouchShip and it will be taken out of your account.',
    noticePassword: 'Then change your password in Me › Account.',
    method: { apple: 'Apple', google: 'Google', email: 'email' },
    footer: 'This email was sent automatically by CouchShip. No need to reply.',
  },
  ja: {
    linkLead:
      'CouchShip アカウントにこのメールアドレスを追加しようとしています。追加すると、このアドレスでもサインインできます。確認コード：',
    verifySubject: 'CouchShip の本人確認コード',
    verifyLead:
      'CouchShip アカウントのデータの書き出しまたは削除の依頼がありました。ご本人の場合は、次のコードを返信してください：',
    verifyIgnore: '心当たりがなければ、このメールは無視してください。何も処理しません。',
    codeSubject: 'CouchShip の確認コード',
    signupLead: 'CouchShip に登録しようとしています。確認コード：',
    resetLead:
      'このメールアドレスは登録済みです。コードを入力すると、パスワードがさきほど設定したものに変わります。確認コード：',
    codeLabel: '確認コード',
    ttl: (m) => `${m} 分間有効です。`,
    signupIgnore: '心当たりがなければ、このメールは無視してください。',
    resetIgnore: '心当たりがなければ、コードを誰にも教えないでください。パスワードは変わりません。',
    noticeSubject: 'CouchShip アカウントに新しいサインインがありました',
    noticeLead: (model, method) =>
      method
        ? `${model} が ${method} であなたのアカウントにサインインしました。`
        : `${model} があなたのアカウントにサインインしました。`,
    noticeWhen: '日時',
    noticeIfNotYou: '心当たりがなければ、CouchShip で「自分ではない、外す」をタップするとアカウントから外れます。',
    noticePassword: 'そのあと「自分 › アカウント」でパスワードを変えてください。',
    method: { apple: 'Apple', google: 'Google', email: 'メール' },
    footer: 'このメールは CouchShip から自動で送信しています。返信は不要です。',
  },
  ko: {
    linkLead: 'CouchShip 계정에 이 이메일을 연결하고 있습니다. 연결하면 이 이메일로도 로그인할 수 있습니다. 인증 코드:',
    verifySubject: 'CouchShip 본인 확인 코드',
    verifyLead:
      'CouchShip 계정 데이터를 내보내거나 삭제해 달라는 요청이 왔습니다. 본인이 맞다면 아래 코드를 답장으로 보내 주세요:',
    verifyIgnore: '본인이 아니라면 이 메일은 무시하세요. 아무것도 처리하지 않습니다.',
    codeSubject: 'CouchShip 인증 코드',
    signupLead: 'CouchShip에 가입하고 있습니다. 인증 코드:',
    resetLead: '이미 가입된 이메일입니다. 코드를 입력하면 비밀번호가 방금 설정한 것으로 바뀝니다. 인증 코드:',
    codeLabel: '인증 코드',
    ttl: (m) => `${m}분 동안 유효합니다.`,
    signupIgnore: '본인이 요청하지 않았다면 이 메일은 무시하세요.',
    resetIgnore: '본인이 요청하지 않았다면 코드를 아무에게도 알려 주지 마세요. 비밀번호는 바뀌지 않습니다.',
    noticeSubject: 'CouchShip 계정에 새 로그인이 있습니다',
    noticeLead: (model, method) =>
      method
        ? `${model}이(가) 방금 ${method}(으)로 계정에 로그인했습니다.`
        : `${model}이(가) 방금 계정에 로그인했습니다.`,
    noticeWhen: '시간',
    noticeIfNotYou: '본인이 아니라면 CouchShip에서 「본인 아님, 제거」를 탭하세요. 계정에서 제거됩니다.',
    noticePassword: '그런 다음 「나 › 계정」에서 비밀번호를 바꾸세요.',
    method: { apple: 'Apple', google: 'Google', email: '이메일' },
    footer: '이 메일은 CouchShip에서 자동으로 보냈습니다. 회신하지 않아도 됩니다.',
  },
  fr: {
    linkLead: 'Vous ajoutez cet e-mail à votre compte CouchShip pour pouvoir aussi vous connecter avec. Votre code :',
    verifySubject: 'Votre code de vérification CouchShip',
    verifyLead:
      'Quelqu’un nous a demandé d’exporter ou de supprimer les données de votre compte CouchShip. Si c’est vous, répondez-nous avec ce code :',
    verifyIgnore: 'Si ce n’était pas vous, ignorez cet e-mail : nous ne ferons rien.',
    codeSubject: 'Votre code CouchShip',
    signupLead: 'Vous vous inscrivez à CouchShip. Votre code :',
    resetLead:
      'Cet e-mail est déjà inscrit. Saisir le code remplacera votre mot de passe par celui que vous venez de choisir. Votre code :',
    codeLabel: 'Code',
    ttl: (m) => `Il est valable ${m} minutes.`,
    signupIgnore: 'Si ce n’était pas vous, ignorez cet e-mail.',
    resetIgnore: 'Si ce n’était pas vous, ne communiquez ce code à personne. Votre mot de passe ne change pas.',
    noticeSubject: 'Nouvelle connexion à votre compte CouchShip',
    noticeLead: (model, method) =>
      method
        ? `${model} vient de se connecter à votre compte avec ${method}.`
        : `${model} vient de se connecter à votre compte.`,
    noticeWhen: 'Date',
    noticeIfNotYou:
      'Si ce n’était pas vous, touchez « Ce n’est pas moi, retirer » dans CouchShip : il sera retiré de votre compte.',
    noticePassword: 'Changez ensuite votre mot de passe dans Moi › Compte.',
    method: { apple: 'Apple', google: 'Google', email: 'un e-mail' },
    footer: 'Cet e-mail a été envoyé automatiquement par CouchShip. Inutile d’y répondre.',
  },
  es: {
    linkLead:
      'Estás añadiendo este correo a tu cuenta de CouchShip para poder iniciar sesión también con él. Tu código:',
    verifySubject: 'Tu código de verificación de CouchShip',
    verifyLead:
      'Alguien nos pidió exportar o eliminar los datos de tu cuenta de CouchShip. Si fuiste tú, respóndenos con este código:',
    verifyIgnore: 'Si no fuiste tú, ignora este correo y no haremos nada.',
    codeSubject: 'Tu código de CouchShip',
    signupLead: 'Te estás registrando en CouchShip. Tu código:',
    resetLead:
      'Este correo ya está registrado. Si escribes el código, tu contraseña pasará a ser la que acabas de elegir. Tu código:',
    codeLabel: 'Código',
    ttl: (m) => `Vale durante ${m} minutos.`,
    signupIgnore: 'Si no fuiste tú, puedes ignorar este correo.',
    resetIgnore: 'Si no fuiste tú, no compartas el código con nadie. Tu contraseña no cambia.',
    noticeSubject: 'Nuevo inicio de sesión en tu cuenta de CouchShip',
    noticeLead: (model, method) =>
      method
        ? `${model} acaba de iniciar sesión en tu cuenta con ${method}.`
        : `${model} acaba de iniciar sesión en tu cuenta.`,
    noticeWhen: 'Fecha',
    noticeIfNotYou: 'Si no fuiste tú, toca “No soy yo, quitar” en CouchShip y se quitará de tu cuenta.',
    noticePassword: 'Después cambia la contraseña en Yo › Cuenta.',
    method: { apple: 'Apple', google: 'Google', email: 'correo electrónico' },
    footer: 'Este correo lo envió CouchShip automáticamente. No hace falta responder.',
  },
}

/** "Send the Mac download link to my e-mail": for people who installed the phone app first and have no Mac client yet; they open this mail on the computer to download. */
export const DOWNLOAD: Record<MailLang, { subject: string; lead: string; after: string }> = {
  'zh-CN': { subject: '在 Mac 上装 CouchShip', lead: '在你的 Mac 上打开这个链接，下载 CouchShip：', after: '装好打开后，用手机上的 CouchShip 扫它出的码，就连上了。' },
  en: { subject: 'Get CouchShip on your Mac', lead: 'Open this link on your Mac to download CouchShip:', after: 'Once it’s open, scan the code it shows with CouchShip on your phone, and you’re connected.' },
  ja: { subject: 'Mac に CouchShip を入れる', lead: 'Mac でこのリンクを開いて CouchShip をダウンロードしてください：', after: '開いたら、表示されたコードをスマホの CouchShip で読み取ればつながります。' },
  ko: { subject: 'Mac에 CouchShip 설치하기', lead: 'Mac에서 이 링크를 열어 CouchShip을 내려받으세요:', after: '설치 후 열면 나오는 코드를 휴대폰의 CouchShip으로 스캔하면 연결됩니다.' },
  fr: { subject: 'Installer CouchShip sur votre Mac', lead: 'Ouvrez ce lien sur votre Mac pour télécharger CouchShip :', after: 'Une fois ouvert, scannez le code affiché avec CouchShip sur votre téléphone, et c’est connecté.' },
  es: { subject: 'Instala CouchShip en tu Mac', lead: 'Abre este enlace en tu Mac para descargar CouchShip:', after: 'Cuando lo abras, escanea el código que muestra con CouchShip en el móvil y quedará conectado.' },
}
