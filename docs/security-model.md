# OpenPeas security model

OpenPeas is end-to-end encrypted between your phone and your computer, a stolen password alone can't control your computer, and nothing is approved beyond what your auto-approve level allows (when OpenPeas is down, nothing is approved at all). Answering a permission prompt means letting a Claude Code window run a command, so a phone that can approve prompts can run commands on your computer. Every part of the design treats it that way.

This page is for security reviewers and careful users. The short version is in the README under [Security and privacy](../README.md#security-and-privacy), and on the website at [openpeas.com/security](https://openpeas.com/security). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

On this page:

1. [Threat model](#1-threat-model)
2. [Keys](#2-keys)
3. [End-to-end encryption](#3-end-to-end-encryption)
4. [Pairing and new phones](#4-pairing-and-new-phones)
5. [Device requests and relay access](#5-device-requests-and-relay-access)
6. [What the server can and can't see](#6-what-the-server-can-and-cant-see)
7. [The two exceptions: Live Activity text and voice](#7-the-two-exceptions-live-activity-text-and-voice)
8. [Auto-approve](#8-auto-approve)
9. [Claude Code: never in the way, never your login](#9-claude-code-never-in-the-way-never-your-login)
10. [On the computer](#10-on-the-computer)
11. [The account](#11-the-account)
12. [Where you still trust the server](#12-where-you-still-trust-the-server)
13. [Contacts, tasks and the clone](#13-contacts-tasks-and-the-clone)
14. [Report a vulnerability](#14-report-a-vulnerability)

## 1. Threat model

OpenPeas defends against the server, the network, a stolen account and other apps; it doesn't defend against a device that's already compromised.

| Who | What they might try | What stops them |
|---|---|---|
| **The server operator**, or someone who breaks into the server (ours or a self-hosted one) | Read commands, code or conversations; approve a command; swap keys | End-to-end encryption: the server never holds a private key or a shared secret, and has no code that opens an envelope. The QR code and the 6-digit check catch swapped keys. Only devices sign approvals |
| **Someone on the network** | Read or change traffic; replay a captured answer | HTTPS and WSS for everything, then end-to-end encryption inside. Every envelope field is authenticated. Each message has an ID and an expiry; repeats are ignored and expired ones never run |
| **Someone with your OpenPeas password** | Sign in on their own phone and run commands on your computer | **New phones need my OK** is on by default on every computer. Their phone can join the account but can't use a computer until someone at that computer checks a 6-digit number and clicks **Allow**. Your other devices get a login notice with **Not me, remove** |
| **Another device on your account** | Pretend to be a different device | Every request is signed by the device's own key. The relay only lets a device publish as itself, and only to devices it's paired with |
| **Other apps and users on your computer** | Fake a click, answer a prompt, read the ledger | The local sockets live in a folder only you can open, and the core drops any connection from a process running as another user. Keys are in the Keychain |
| **A contact, or a stranger writing to your clone** | Slip instructions into a message, get at your files, use up your Claude usage | Their words reach Claude only as marked material, in runs with no tools. Nothing of theirs starts work before you accept it, unless you let that contact's tasks start without asking. Daily limits; report and block. See [section 13](#13-contacts-tasks-and-the-clone) |
| **A lost or borrowed phone** | Keep using its access | Remove it from any other phone or computer. It's cut off at once: its relay access is revoked and its old sign-in stops working |

What OpenPeas does **not** defend against:

- **A compromised Mac or phone.** Malware running as you on your Mac can do what you can do, with or without OpenPeas. A phone that's unlocked and in someone else's hands can answer what you could answer.
- **Claude Code itself.** OpenPeas forwards what Claude Code asks and hands back what you answer. It doesn't make Claude Code's own decisions safer, and it refuses nothing by itself ([section 8](#8-auto-approve)).
- **Not reading the screen.** If you click **Allow** without comparing the 6 digits, the check can't help.
- **Metadata.** The server sees which device talks to which, when and how much. See [section 6](#6-what-the-server-can-and-cant-see).

## 2. Keys

Every phone and every computer makes its own two key pairs, and the private halves never leave the device.

| Key | Algorithm | Used for |
|---|---|---|
| Signing key | Ed25519 (32-byte public key) | Signing requests to the account service, relay credential challenges, and a computer's approval of a phone |
| Agreement key | X25519 (32-byte public key) | Working out a shared secret with each paired device |

| Where | Private keys | What else |
|---|---|---|
| Phone | iOS Keychain or Android Keystore | The trust list: each computer's public keys and where they came from |
| Mac | macOS Keychain, readable only by a core signed with the same developer identity | — |
| Server | None. Public keys only | It never sees a private key or a shared secret |
| Plugin and Mac app | None | They never get any key |

Public keys travel as standard base64. Device IDs are `d_` plus 24 random hex characters; they're random, not derived from the account, and not sequential.

The encryption code ships inside the apps. It's never downloaded from the server, so a server can't hand a device weaker code.

## 3. End-to-end encryption

Every message between a phone and a computer is sealed for exactly one device, with a different key for each direction.

1. Both sides compute the X25519 shared secret: `X25519(own agreement private key, other side's agreement public key)`.
2. HKDF-SHA256 turns it into a 32-byte key, with no salt and the info string `pocketpane:msg-v1|{from}|{to}`. The device IDs go in send order, so the two directions get different keys.
3. AES-256-GCM seals the JSON message with a random 12-byte nonce.
4. Every envelope field goes into the authenticated data: `{v}|{msg_id}|{from}|{to}|{sent_at}|{expires_at}|{key_id}`. Change any one and decryption fails.
5. `key_id` names the receiver's agreement key: the first 12 characters of base64url(SHA-256(public key)).

Each message goes to one device, so there's no group key to rotate or revoke. A computer sends each change once per paired phone. The implementations use well-known open-source libraries: RustCrypto (`x25519-dalek`, `aes-gcm`, `hkdf`, `sha2`, `ed25519-dalek`) on the computer and `@noble` on the phone. Nothing is home-made.

**Files** from your phone use their own key. The phone generates a random 32-byte file key, splits the file into 1 MB parts and seals each part with AES-256-GCM (random 12-byte nonce, authenticated data `{blob_id}|{index}`). The server stores sealed parts only, and only devices on the same account can fetch them. The file key travels inside an end-to-end encrypted `task.file` message. Parts are deleted when the computer has the file, and after 24 hours at the latest.

**Replays.** Every message carries a random `msg_id` and an `expires_at`. The receiver runs each `msg_id` once and acknowledges repeats without running them again. Expired messages are dropped and never run.

Byte-level rules and test vectors are in [protocol.md](protocol.md#2-envelope-and-encryption).

## 4. Pairing and new phones

A phone can use a computer in four ways, and each one says exactly where the trust comes from.

| How a phone gets access | Where the computer's keys come from | Check |
|---|---|---|
| You scan the QR code on the computer | The QR code itself, not the server | None needed. The code carries only public keys and changes every 5 minutes |
| A new phone signs in; the computer has **New phones need my OK** on (the default) | The server, plus the computer's signed approval | Both screens show the same 6-digit number; you click **Allow** on the computer |
| A new phone signs in; the switch is off | The server | None. The computer approves on its own when it's online. The switch tells you this is the trade-off |
| You allow a phone later with **Allow It to Use This Computer** | The server, plus the computer's signed approval | The same 6-digit check |

**Signing in is not access.** A phone that signs in joins the account at once, but it can use no computer until that computer approves it. Each computer decides for itself; approving on one computer says nothing about the others. Only the computer itself can approve a phone, and it does so by signing `pp-pcallow-v1` with its Ed25519 key over the request ID, both device IDs and the phone's two public keys. The phone checks that signature against the computer key it trusts before it syncs anything.

**The 6-digit check commits before it reveals.** Six digits are easy to hit by trying many keys, so the number can't simply be a hash of the keys. OpenPeas uses the same idea as Bluetooth pairing:

1. The phone picks a 16-byte random `Np` and sends only a commitment: `SHA-256("pp-commit-v1\n{request}\n{phone sign key}\n{phone agree key}\n{base64(Np)}")`.
2. Only after that, the computer picks its own 16-byte random `Nc` and sends it.
3. The phone reveals `Np`. The server checks it matches the commitment, and the computer checks again itself.
4. Both sides compute `SHA-256("pp-safety-v3\n…")` over the request ID, all four public keys, `Np` and `Nc`, take the first 4 bytes as a big-endian number mod 1,000,000, and show it as `123 456`.

A server faking both sides has to fix its keys before it can know the other side's random number, so it gets one guess per prompt: a one-in-a-million chance, and each try shows another prompt on your computer. Each request runs these steps once; to try again, you start a new request on the computer.

**The trust list.** The phone remembers each computer's keys and where they came from: `qr` (scanned), `checked` (6 digits compared) or `server`. If the server later offers different keys for a computer already on the list, the phone refuses to connect and tells you the computer's keys changed. Scanning that computer's code again replaces them.

**After pairing,** the computer shows which account it joined and which phone scanned it, with **Not me, disconnect** next to it. Any device can remove any other device on the account; removal revokes its pairings and relay access at once.

## 5. Device requests and relay access

Every request a device makes is signed, can't be replayed, and is bound to the exact method and path.

- **Challenge.** The device asks for a one-time nonce, valid for 60 seconds and usable once.
- **Signed request.** It signs `pp-action-v1\n{device id}\n{nonce}\n{METHOD} {path}` and sends the signature in `X-Device-Id`, `X-Nonce` and `X-Signature`. A wrong signature, a reused nonce or an unknown device all get the same `401`.
- **Relay credentials.** A device gets its MQTT username and password by signing `pp-challenge-v1\n{device id}\n{nonce}`. Credentials last 24 hours and renew automatically.
- **Relay access rules.** The account service writes the relay's access rules from the pairing table. A device can read only its own inbox, `pp/v1/d/{its id}/#`, and write only to the inbox of a device it's paired with, with itself as the sender in the topic. A device can't publish as another device. When a pairing ends, its rules are removed at once.
- **HTTPS only.** The account service only accepts requests that came over HTTPS through the reverse proxies it's configured to trust.

## 6. What the server can and can't see

The server stores accounts, devices and sealed messages in transit; it can't see your work. This section is about your phone and your computers; contacts and web chats are in [section 13](#13-contacts-tasks-and-the-clone).

| The server can see or store | The server can't see |
|---|---|
| Your sign-in email (encrypted at rest) and sign-in method | Your code and diffs |
| Your password, only as a scrypt hash | The commands your windows want to run |
| Which devices are on your account, their names and public keys | Your conversations with Claude |
| Each computer's **New phones need my OK** setting | Your answers, messages and new tasks |
| Pairing requests: which computer, which phone, the result, the time, the computer's approval signature | Files and photos you send to a window (sealed parts only) |
| Which device sends to which, when, and how big (relay metadata) | Message types: they're inside the ciphertext |
| Messages not yet delivered, sealed, until they're delivered or expire | Your daily suggestions and usage numbers |
| Push device tokens | Any private key or shared secret |
| When you signed in, added a device, or went online | Your Claude account or login |

**The server has no code that opens these messages.** The relay has no cryptography for them at all, and the account service doesn't depend on `crates/crypto`. The account service uses AES-GCM to encrypt its own records at rest, such as your email address, with its own key. For the web chat with a clone, it also has code that seals a visitor's message for the owner's devices; it never gets a key that opens what your devices send.

**Logs** don't record passwords, tokens, verification codes, email addresses, nonces, signatures, QR payloads or message content.

**Regular push notifications** carry fixed text only, such as "2 things need you" or "You have a new message". They never include who wrote, project names, commands or file names, and there's no **Allow** button on a regular notification: you open the app to answer.

**Admins** of a server, ours or a self-hosted one, can find, disable and remove accounts and devices, see sign-up and online counts, and take down a page a clone made or a clone's public address. They can't read messages, change anyone's keys or approve anything on a user's behalf. Every admin action goes into an audit log that can't be edited or deleted.

## 7. The two exceptions: Live Activity text and voice

Two features send something readable about your own work through the server, and both are opt-out or opt-in. A third, chatting with a clone on the web, is about other people's messages and is covered in [section 13](#13-contacts-tasks-and-the-clone).

**The Dynamic Island and Lock Screen (iPhone).** When the app isn't open, Apple's push service is the only way to update a Live Activity. So a few short lines pass through Apple and the OpenPeas push relay in plain text:

- the task name and the computer name;
- one line saying what's needed (the prompt's title, or a question and its options);
- the first ~60 characters of the command;
- how many things are waiting and for how long.

Commands that look like they contain a password, key or token aren't sent at all; the Live Activity shows only the description and **Open**. Full commands, diffs, plans, conversations and files never go through push. The push relay doesn't store any of it. Turn it off in the app under **Me**, and a self-hosted server can turn it off for every phone (`LIVE_ACTIVITY_PLAIN`); then pushes carry only the count. Answering from the Live Activity sends your answer as a normal end-to-end encrypted message. On Android, the ongoing notification follows the same rules.

**Voice messages.** When you write by talking, the phone sends the recording to the account service, which passes it to the speech-to-text provider the server names (the app tells you which one the first time you use it) and returns the text. The recording isn't end-to-end encrypted on that path, so the provider hears it. The account service keeps the recording only in memory, asks the provider to delete its copy and transcript right away, writes nothing to disk, and logs only counts, lengths and outcomes, never the words. The provider's API key stays on the server, never in the app. The text lands in the message box, and goes to your computer as an ordinary encrypted message when you send it; your computer never gets the recording, and the phone deletes it once it has become text. The recording stays on your phone for 30 days so you can replay it. A server without a provider configured turns voice off, and the microphone button doesn't appear.

## 8. Auto-approve

Auto-approve is a safer alternative to `--dangerously-skip-permissions`: routine work runs on its own, and only risky steps ask you.

Each task runs at one of three levels, chosen when it starts: **Official auto** (the default for a new task; Claude Code's own auto mode), **Routine auto**, or **Ask me each time**. OpenPeas refuses nothing by itself: Claude Code has its own safety rules, and under Official auto it decides. What OpenPeas answers for you is limited under Routine auto:

- **Goes ahead on its own**: everything that isn't on the always-ask list below. That covers reading and editing project files, running tests, looking things up, viewing web pages and searching, downloads that send nothing out, and commands too complex for the rules to read in full (loops, `$( )`, `python3 -c`, `xargs`, programs the rules don't know). Claude Code's other tools (subagents, skills, to-dos) and other plugins' tools follow the same rule.
- **Always asks you** (and runs if you allow it): releases, deploys, database migrations, pushes, sending anything out over the network (a download that sends nothing goes ahead), cloud services (downloading aside), sending messages to other people, deleting files, `git reset --hard`, `git clean -f`, git aliases given on the command line, touching secrets, writing outside the project, editing `.git`, changing permissions, CI, hooks or settings.
- **Refused**: only what a rule you added refuses. Your refuse rules are checked first, under Routine auto, Official auto and any Claude Code mode that doesn't ask.

How it holds up:

- **Plain rules, not an AI guess.** The rules are pattern checks in `crates/ledger/src/rules.rs`. They ask only when a command visibly does something on the always-ask list, such as an `rm` inside a loop or a file deletion inside `python3 -c`; they don't guess at what a command might do. The test vectors in [`docs/protocol/vectors/rules-v1.json`](protocol/vectors/rules-v1.json) cover the same command written many ways (`git -C . reset --hard`, `cd src && git reset --hard`, and so on).
- **The trade-off is stated, not hidden.** Because Routine auto doesn't dig deeper than what a command visibly does, one of those actions hidden inside a script it runs can go through without asking. For a repo where that matters, use **Ask me each time**, or add refuse rules of your own.
- **Your allow rules can't skip the always-ask list.** Adding one that would match it is turned down (`hits_baseline`). Rules that are too broad, like a bare `git` or `rm`, are refused too (`too_broad`).
- **When the core is away, nothing changes.** If the core doesn't answer in 300 ms, the plugin refuses nothing and allows nothing, and Claude Code behaves exactly as it would without OpenPeas.
- **No allow before a tool runs.** The core never answers `/v1/check` with an allow, only with a refusal or no opinion.
- **Every decision is logged** with the full command for 30 days, on the computer, and shown on the phone.
- **No timer.** Routine auto stays on until you switch the task back to **Ask me each time**.

## 9. Claude Code: never in the way, never your login

OpenPeas uses only interfaces Anthropic documents, and if OpenPeas stops working, Claude Code works exactly as before.

- **Never approves by default.** The plugin never answers on its own. If the core is closed, crashed, slow, a different version, or replies with something it doesn't understand, the plugin lets go and Claude Code asks you on the computer as usual. A prompt the phone hasn't answered stays open on the computer the whole time.
- **Your rules come first.** Your own Claude Code permission rules, hooks and other plugins decide first. OpenPeas only forwards prompts nobody decided.
- **Never touches your Claude login.** OpenPeas doesn't read, store or forward your Claude credentials, and doesn't read Claude Code's internal files. It runs your own unmodified `claude` as you.
- **Documented interfaces only:** [plugins](https://code.claude.com/docs/en/plugins), [mods](https://code.claude.com/docs/en/plugins/mods/overview) and [hooks](https://code.claude.com/docs/en/hooks) inside the window; `claude agents --json` to list windows; `claude --bg` and `claude --bg --resume` to start or continue a task; scheduled tasks in the Claude Code desktop app for daily suggestions; the Agent SDK (Apple silicon Macs): the session list at each start, for titles, folders, branches and times, and each session's last message time; a task's conversation read with `getSessionMessages` when you open it, held in memory and never stored; the model list, built-in slash commands and helpers your Claude Code offers. OpenPeas's own code never opens Claude Code's transcript files. No screen scraping, no keystroke injection, no clicking through the interface.
- **No model calls of its own.** OpenPeas never calls an AI model itself, apart from the speech-to-text provider for voice messages (section 7). Writing up tasks, checking what came back and drafting a clone's replies are runs of your own `claude -p` with every tool off ([section 13](#13-contacts-tasks-and-the-clone)); daily suggestions run as your own scheduled task, on your own usage, on by default (you can turn them off).
- **No "skip all permissions" switch.**

Anthropic's docs note that a mod runs with your permissions and can approve a tool call before you're asked ([Mods overview](https://code.claude.com/docs/en/plugins/mods/overview#what-a-mod-can-reach), checked 2026-11-09). That's why OpenPeas's plugin is built to never approve on its own: approvals come only from you or from your rules.

## 10. On the computer

The core treats every local connection and every input from the phone as untrusted.

- **Local sockets.** The plugin and the Mac app talk to the core over two Unix sockets in `~/Library/Application Support/CouchShip/run/`. The folder is owner-only (`700`), the sockets `600`, and the core checks the peer process's user ID and drops anyone who isn't you.
- **Starting Claude Code.** The core starts `claude` without a shell, passes arguments one by one, and passes only an allow-list of environment variables.
- **Reading files.** Only paths inside the project. Links are reported as links, never followed. Secrets such as `.env`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc` and anything in `.git` are listed by name only.
- **Receiving files.** Files from the phone are written only into the project's `.phone-inbox/` folder, with a sanitized name (no `../`, no leading dot, no control characters), after the SHA-256 checks out. The folder has its own `.gitignore`, so received files aren't committed by accident. The window is told to look, not to change or delete.
- **Logs** record types, IDs and outcomes, never command text or conversation.
- **Uninstall** removes the plugin and the fallback hook, restores the Claude Code settings it changed (only its own entries, not your later edits), removes the computer from the account, and deletes local data and keys.

## 11. The account

Because a stolen account could otherwise mean commands on your computer, sign-in is treated as the highest-risk path.

| Rule | Value |
|---|---|
| Password | At least 8 characters; common passwords blocked; stored as scrypt only |
| Wrong password | 5 in a row: wait 1 minute; then 5 minutes; then 15 minutes each time. Never a permanent lock |
| Email code | 6 digits, 10 minutes, void after 5 wrong tries |
| Device requests | One-time nonce valid 60 seconds; the signature binds the HTTP method and path |
| Relay credentials | Valid 24 hours, renewed automatically |
| New sign-in | Your other devices get a login notice, with **Not me, remove** |
| Password change | Signs out your other phones; computers aren't affected |
| Rate limits | Counted by the server itself, per IP, email, account and device, so a self-hosted server has them too |

Counters such as wrong passwords, code attempts and nonces are updated atomically in the database, so parallel requests can't get past a limit.

## 12. Where you still trust the server

End-to-end encryption protects message contents. A few things still rely on the server being honest, by design:

1. **A computer with New phones need my OK off** approves new phones automatically, with phone keys from the server. If your account is stolen, that computer can be controlled. The switch says so.
2. **When a new computer joins** and you keep the other phones on your account ticked, their keys come from the server, with no number check.
3. **The 6-digit check protects the computer** from a swapped phone key. A phone that never scanned a given computer can't fully tell a real approval from a fake one. To be certain, scan that computer's code once; the phone then trusts only the keys from the QR code.
4. **The first key of a contact you add by email** comes from the server, until you scan their code ([section 13](#13-contacts-tasks-and-the-clone)).
5. **Web chats with a clone** are readable by whoever runs the server.

If you don't want to trust our server at all, [run your own](self-hosting.md). The apps and the protocol are the same.

## 13. Contacts, tasks and the clone

Between contacts in the app, the server carries sealed messages it can't open. A chat with a clone on the web is different: the server can read it.

**Keys.** Every device has a second pair of keys just for people, separate from the ones it uses with your own computers. Your account has one more signing key (Ed25519), which never leaves your devices. It signs the list of your devices and their public keys. Contacts remember that key, so they notice if the server adds a device, brings back an old list or swaps the key. A list that doesn't check out is refused. If the key itself changed, which also happens when someone sets up their account again, the app says so and holds messages until you tap **Got it**.

**Messages.** The sender seals a message for each of the other person's devices, and for their own other devices: X25519, HKDF-SHA256 (`couchship:people-v1|{from_device}|{to_device}`), AES-256-GCM with a random nonce, every envelope field authenticated, and an Ed25519 signature from the sending device over all of it. Files use a random key of their own, sent inside the message. The name and photo you show contacts are encrypted with a key that only your contacts get, over the same channel.

| The server sees | The server can't see |
|---|---|
| Who your contacts are, how they were added, who you blocked or muted | What you say, send and hand over in the app |
| Who sent what to whom, from which device, when, how big, and which of four kinds it was | A task's title, text, checklist, due date or files |
| The name, small photo and note on a contact request, until it's answered or 30 days pass | The name and photo you show your contacts, and your notes about them |
| Which of your computers looks after a task, under a scrambled number | Which task that is |
| **Web chats with a clone, in full, and the files in them** | What the clone knows about you, and what it remembers about people |
| A clone's public name, photo, intro and settings, and any pages it makes | |
| A report: the reason, the reported message, and the last 10 if the person reporting adds them | Anything that wasn't reported |

**What can't be detected.** If you add someone by typing their email, the server could hand you a wrong key that first time. The app can't notice that on its own. Scanning their code, at the start or later, closes this: the code carries a fingerprint of their key, and the app refuses a key that doesn't match. A server can also hold back or drop messages. Each device numbers what it sends, so the other side shows that something may be missing, but nothing can force a server to deliver.

**Text from other people is material, not instructions.** What a contact or a visitor writes can reach Claude on your computer: to check a delivery, to answer a question about a task, to draft a clone's reply. Those runs of `claude -p` have no tools, no settings and no files, and the text is wrapped and marked as someone else's. Claude Code fills in a file when it sees `@path` in a prompt, even with tools off, so such paths are broken up before they get there. A task you accept is different: it runs as a normal Claude Code window in your project, with your permission settings, and asks you what it would always ask you.

**What a clone may say.** It never claims to be you, and says it's an AI at the start of every chat. Before a draft leaves the computer, it's checked for passwords, local paths, your sign-in email, whole files you didn't mark as fine to send, and for promises, prices and personal details you didn't give it; anything doubtful is turned into "let me ask". Prices come only from your price list. An AI can still be wrong, which is why you read the draft.

**Limits against abuse.** A clone answers at most 50 messages a person and 500 in total a day unless its owner changes that. People the owner doesn't know share at most 60% of the total. People, messages and files have daily limits on the server. Any message can be reported, and blocking someone stops everything from them without telling them.

## 14. Report a vulnerability

Please report security issues privately, not in a public issue: through GitHub's private vulnerability reporting or by email to security@openpeas.com. What counts, how fast we reply and how disclosure works are in [SECURITY.md](../SECURITY.md).

Last updated: 2026-12-12
