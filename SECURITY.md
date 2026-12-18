# Security policy

OpenPeas lets a phone answer permission prompts for Claude Code on your computer, so we treat security bugs as the most important bugs we have.

## Report a vulnerability

**Please don't open a public issue.** Report it privately in either of these ways:

- **GitHub:** [Report a vulnerability](https://github.com/OpenPeas/openpeas/security/advisories/new) (private vulnerability reporting).
- **Email:** security@openpeas.com

Include what you found, the steps to reproduce it, and what an attacker could do with it. A proof of concept helps, but please don't access other people's accounts or data to build one. Test against your own self-hosted server where you can.

## What happens next

- We confirm we received your report within 3 business days.
- We tell you whether we can reproduce it and how we plan to fix it.
- We fix it, release the fix, and then publish an advisory. We credit you in the advisory unless you'd rather stay anonymous.
- Please give us 90 days before you disclose it publicly. If it's being exploited, we'll move faster and keep you posted.

## Supported versions

We fix security bugs in the latest release only. The phone app updates through the App Store and Google Play, and the Mac app updates itself. If you run your own server, keep it on the latest release.

## What counts

Especially interesting:

- Reading or changing someone's content (code, commands, conversations, files) without their devices' keys.
- Approving a permission prompt, starting a task or sending a message without the user.
- Getting around the fixed "always deny" and "always ask" lists, or making OpenPeas approve more than Claude Code would without it.
- Getting Claude on someone's computer to read a file, run a command or start work through a message, a task or a chat with their clone, without them accepting it.
- Reading messages between contacts, or getting a wrong key accepted without either person being told.
- A page made by a clone that sends what a visitor types somewhere else.
- Adding a phone to someone's account or computer without the 6-digit check or the "allow on the computer" step.
- Getting the server or push relay to keep content it shouldn't (see [what the server stores](README.md#security-and-privacy)).
- Bypassing rate limits on sign-in and verification codes.

Usually not in scope: reports that need a jailbroken or rooted device, physical access to an unlocked computer, missing security headers with no concrete attack, or denial of service by sheer traffic.

## The security model

A summary is in the README under [Security](README.md#security-and-privacy). The full model, with what each part can and can't see, is in [docs/security-model.md](docs/security-model.md).
