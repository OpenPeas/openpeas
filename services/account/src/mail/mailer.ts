// Mail sending (BE-69). Two implementations:
//   SmtpMailer: real sending, the only one allowed in production (a single SMTP sender, used by self-hosted and official hosting alike, see smtp.ts);
//   OutboxMailer: a stand-in that writes mails to a file, allowed only outside production (APP_ENV=development or test, BE-41); tests and local development read codes from the file.
// A failed send throws; callers must not treat it as sent (a failed send does not count as a delivered code).
// The mail text is in templates.ts (six languages, plain text plus HTML); addresses that must not be mailed again (bounces, complaints) are checked first in send.ts.
import { appendFileSync } from 'node:fs'
import { type OutgoingMail, type SmtpConfig, smtpSend } from './smtp.ts'
import type { CodeKind, MailLang } from './templates.ts'

export type { CodeKind }
/** Kinds of mail: verification code (sign-up, reset), login notice, admin verifying the sender. */
// Clone and contacts: reports to the operator mailbox, contact-key reset codes and notices (mail/people-templates.ts)
export type MailKind =
  | CodeKind
  | 'login_notice'
  | 'verify_identity'
  | 'download_link'
  | 'report'
  | 'key_reset_code'
  | 'key_reset'
  | 'device_added'
  // Notifications for web visitors (S6a, mail/web-templates.ts)
  | 'web_reply'
  | 'web_request'
  | 'web_ask_accepted'
  | 'web_ask_declined'
  | 'web_broadcast'
  // Short ID (mail/id-templates.ts): verify the e-mail when someone from another server claims an ID; reclaim unused IDs
  | 'id_code'
  | 'id_reclaim'
  // Take an ID back through the registry with the e-mail it was claimed with (ids/recover.ts): verification code, "someone is taking it back, cancel here"
  | 'id_recover_code'
  | 'id_recover'

export interface MailOut extends OutgoingMail {
  kind: MailKind
  lang: MailLang
  /** Send time (ms) */
  at: number
  /** Verification code (only for code-type mails). Used only by the file stand-in; SMTP ignores it */
  code?: string
}

export interface Mailer {
  send(m: MailOut): Promise<void>
}

export class SmtpMailer implements Mailer {
  private cfg: SmtpConfig
  constructor(cfg: SmtpConfig) {
    this.cfg = cfg
  }
  async send(m: MailOut): Promise<void> {
    await smtpSend(this.cfg, { to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers })
  }
}

/**
  * Mail stand-in: one JSON line per mail. Code-type mails still have to, code, kind, at (read by lastEmailCode in test/helpers.ts),
  * plus lang, subject, text, html, which tests use to check the text.
 */
export class OutboxMailer implements Mailer {
  private file: string
  constructor(file: string) {
    this.file = file
  }
  async send(m: MailOut): Promise<void> {
    const line = {
      to: m.to,
      ...(m.code ? { code: m.code } : {}),
      kind: m.kind,
      at: m.at,
      lang: m.lang,
      subject: m.subject,
      text: m.text,
      html: m.html,
      ...(m.headers ? { headers: m.headers } : {}),
    }
    appendFileSync(this.file, `${JSON.stringify(line)}\n`)
  }
}

/** Nothing configured (only when assembled directly, bypassing configFromEnv): every send fails rather than pretending to send. */
export class NoMailer implements Mailer {
  async send(): Promise<void> {
    throw new Error('Mail sending is not configured')
  }
}
