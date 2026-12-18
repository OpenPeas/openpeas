// Sends a few sample mails to see whether they land in spam (one each to Gmail, Outlook, iCloud).
// Sends with the production sender configuration (SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, optional SMTP_FROM_NAME, SMTP_PORT, SMTP_SECURITY, same as the account service),
// text, headers and HTML identical to what the account service sends (same templates.ts, smtp.ts). The verification code is a random 6 digits and cannot be used to sign in.
//
// Usage:
//   SMTP_HOST=email-smtp.us-east-1.amazonaws.com SMTP_USER=… SMTP_PASSWORD=… SMTP_FROM=no-reply@couchship.com \
//     node scripts/mail-sample.ts --to a@example.com,b@example.net,c@example.org [--langs en,zh-CN | --all-langs] [--kinds signup,reset,login_notice]
// While SES is still in the sandbox, recipient addresses must be verified in SES first.
import { randomInt } from 'node:crypto'
import { smtpFromEnv } from '../src/config.ts'
import { smtpSend } from '../src/mail/smtp.ts'
import { MAIL_LANGS, type MailLang, renderCodeMail, renderLoginNoticeMail } from '../src/mail/templates.ts'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}

const smtp = smtpFromEnv(process.env)
if (!smtp) {
  console.error('SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM)')
  process.exit(2)
}
const to = (arg('to') ?? '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean)
if (to.length === 0) {
  console.error('Use --to for recipient addresses, comma-separated')
  process.exit(2)
}
const langs: MailLang[] = process.argv.includes('--all-langs')
  ? [...MAIL_LANGS]
  : ((arg('langs') ?? 'en').split(',').filter((l) => (MAIL_LANGS as readonly string[]).includes(l)) as MailLang[])
const kinds = (arg('kinds') ?? 'signup,login_notice').split(',')

let failed = 0
for (const addr of to) {
  for (const lang of langs) {
    for (const kind of kinds) {
      const mail =
        kind === 'login_notice'
          ? renderLoginNoticeMail({ model: 'iPhone 17 Pro', method: 'email', at: Date.now(), lang, hasPassword: true })
          : renderCodeMail({
              code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
              kind: kind === 'reset' ? 'reset' : 'signup',
              ttlMinutes: 10,
              lang,
            })
      try {
        await smtpSend(smtp, { to: addr, ...mail })
        console.log(`sent: ${addr} ${lang} ${kind}`)
      } catch (e) {
        failed++
        console.log(`not sent: ${addr} ${lang} ${kind}: ${(e as Error).message}`)
      }
    }
  }
}
process.exit(failed ? 1 : 0)
