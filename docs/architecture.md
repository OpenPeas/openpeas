# OpenPeas architecture

OpenPeas connects the Claude Code windows on your computer to your phone through an end-to-end encrypted relay, and the computer is the only place where anything is decided. Claude Code keeps running on your own computer, under your own account. OpenPeas adds a phone app, a Mac app, a Claude Code plugin and a small server around it, and each part has exactly one job.

This page is the full version of [How it works](../README.md#how-it-works) in the README. The wire format is in [protocol.md](protocol.md), and the security design in [security-model.md](security-model.md).

On this page:

1. [The parts](#1-the-parts)
2. [One source of truth for every fact](#2-one-source-of-truth-for-every-fact)
3. [Inside the Mac app](#3-inside-the-mac-app)
4. [What happens when you tap Allow](#4-what-happens-when-you-tap-allow)
5. [Other flows](#5-other-flows)
6. [Offline, reconnecting and sleep](#6-offline-reconnecting-and-sleep)
7. [When something breaks](#7-when-something-breaks)
8. [More than one computer or phone](#8-more-than-one-computer-or-phone)
9. [Self-hosting](#9-self-hosting)
10. [Code layout and dependency rules](#10-code-layout-and-dependency-rules)
11. [Contacts, handing tasks over, and the clone](#11-contacts-handing-tasks-over-and-the-clone)

## 1. The parts

OpenPeas has seven parts: three on your devices, one inside Claude Code, and three on the server.

```mermaid
flowchart LR
    subgraph phone["Your phone"]
        app["Phone app<br/>iOS · Android"]
    end
    subgraph server["Server (ours or yours)"]
        account["Account service<br/>+ admin console"]
        relay["Relay<br/>Mosquitto, MQTT over WebSocket"]
    end
    push["Push relay"]
    apns["Apple / Google push"]
    subgraph mac["Your Mac"]
        ui["Mac app<br/>Swift"]
        core["Core<br/>Rust, runs in the background"]
        plugin["Plugin<br/>in every Claude Code window"]
        cc["Claude Code windows"]
    end

    app <-->|encrypted messages| relay
    relay <-->|outbound connection only| core
    app -->|HTTPS| account
    core -->|HTTPS| account
    account -->|device token + fixed text| push
    push --> apns
    apns --> app
    ui <-->|local socket| core
    plugin <-->|local socket| core
    plugin <--> cc
```

| Part | Where it runs | What it does | What it never does |
|---|---|---|---|
| **Phone app** (`apps/mobile`) | iPhone, iPad, Android | Shows what the computer says: cards waiting for you, tasks, progress, today's suggestions, usage. Sends your answers, messages and new tasks. Draws the Dynamic Island and Lock Screen Live Activity. Keeps your contacts and chats itself ([section 11](#11-contacts-handing-tasks-over-and-the-clone)) | Decide anything about your windows. It doesn't work out task state on its own; it draws the computer's book of record |
| **Mac app** (`apps/desktop/mac`) | Your Mac | The menu bar window, the main window, pairing screens, notifications. Draws the core's state and hands clicks back | Hold state or make decisions. If it crashes or you close it, nothing else stops |
| **Core** (`crates/core`) | Your Mac, in the background | The book of record: every window, task, card, command, rule and setting. Encrypts and decrypts, talks to the relay and the account service, starts `claude --bg`, reads git, receives files from the phone | Send anything readable to the server |
| **Plugin** (`plugin`) | Inside every Claude Code window | Reports what the window is doing, forwards permission prompts, and carries out what the core asks: send a message, stop, run a slash command | Hold keys, or answer on its own. If the core doesn't reply, Claude Code asks you on the computer as usual |
| **Account service** (`services/account`) | Server | Accounts and sign-in, devices and their public keys, pairing and the 6-digit check, relay credentials and access rules, encrypted file parts, push requests, voice transcription hand-off, the mailbox between contacts, the web chat with a clone, the admin console at `/admin` | Hold a device's private key or shared secret, or read what the apps send each other. The web chat is the one thing it can read ([section 11](#11-contacts-handing-tasks-over-and-the-clone)) |
| **Relay** (Mosquitto) | Server | Passes encrypted envelopes between paired devices, keeps a persistent session for each device while it's offline | Read a message. Each device can only read its own inbox and write to the inboxes of devices it's paired with |
| **Push relay** (`services/push-relay`) | Run by OpenPeas, shared by every server | Sends push notifications to Apple and Google for every OpenPeas server, ours and self-hosted ones | Store message content. It holds device tokens only |

The admin console (`apps/admin`) is a set of web pages served by the account service. Admins can find, disable and remove accounts and devices, and take down a page a clone made or a clone's public address. They can't read messages or approve anything, and every admin action goes into a log that can't be edited.

## 2. One source of truth for every fact

Every fact in OpenPeas has exactly one owner, so the phone and the computer never disagree about what happened.

- **The computer is the book of record.** The core's ledger is the shared truth for both sides. The phone keeps no state of its own about your windows; it shows the latest snapshot plus patches. (Contacts are separate: [section 11](#11-contacts-handing-tasks-over-and-the-clone).)
- **The plugin reports and acts.** It tells the core what a window did and does what the core says. It decides nothing.
- **The relay only forwards.** It moves sealed envelopes. It can't open them, and they don't need it to be trusted.
- **The phone only shows and sends.** An answer from the phone is a request. The core decides whether it takes effect and replies with the outcome.

| Fact | Where it starts | Who writes it | How the phone gets it |
|---|---|---|---|
| Conversation (what you said, what Claude answered) | The Claude Code window's own transcript | The window | The plugin reports new text; the core forwards it in `task.detail`. For the part from before OpenPeas was set up, the core reads it with the Agent SDK's `getSessionMessages` when the task is opened (Apple silicon Macs), holds it in memory only and puts it before what the plugin saw |
| Window state, progress, cards waiting for you | The core's ledger | Plugin events, recorded by the core | Snapshot and numbered patches (`ledger.snapshot`, `ledger.patch`) |
| Commands from the phone | The core's ledger, recorded before they run | The phone asks; the core records | The core acknowledges, then reports the outcome |

**First to the book of record wins.** When you answer the same card on the phone and on the Mac, the first answer the core records is the one that runs. The other side gets `handled_on_pc` or `handled_by_other_phone`, and nothing runs twice. If you answer in the terminal first, the phone's card disappears with the reason `answered_on_pc`.

**The core checks itself against Claude Code.** Every 30 seconds it runs `claude agents --json`. If the ledger and the real window disagree about busy, idle or closed, the window wins: the core fixes the ledger and logs the change.

## 3. Inside the Mac app

The Mac app is three programs in one bundle, `CouchShip.app`.

```
┌───────────────────────── CouchShip.app ─────────────────────────┐
│  Mac app (Swift)  ──ui.sock──▶  Core (Rust, background) ──MQTT──▶ relay ──▶ phone
│  menu bar window,               ledger, encryption,     ──HTTPS─▶ account service
│  main window, pairing           pairing, launcher
│                                       ▲
│  Plugin (TypeScript) ──plugin.sock────┘
└──────────│──────────────────────────────────────────────────────┘
           └── installed into Claude Code, loaded in every window
```

| Process | What it is | Started by | Stops when |
|---|---|---|---|
| Core, `couchship-core` | A headless Rust program inside the bundle | Registered as a login item (`SMAppService` LaunchAgent) on first launch; macOS restarts it if it crashes | You choose **Quit OpenPeas**, or uninstall |
| Mac app | A menu bar app. It shows a Dock icon only while the main window is open | You, and at login if you leave that on | You choose **Quit**. Closing the windows only hides them |
| Plugin | A Claude Code mod | Claude Code, once per window | The window closes |

Why it's split this way:

- **One core, written once.** The ledger, pairing, encryption and protocol are the same on every operating system. The Windows client is planned and will reuse the same core with a native Windows interface.
- **Rust for the core.** No runtime to install, a small footprint for something that runs all day, and one codebase for macOS and Windows.
- **Native interface.** The menu bar item, notifications and Dock behaviour are system features. SwiftUI and AppKit reach them directly and use little memory.
- **Two processes.** If the interface crashes or every window is closed, the core keeps running and your phone keeps working. The core can also run on its own in tests.
- **TypeScript for the plugin.** Claude Code loads mods written in TypeScript.

The core is a single writer. Everything that changes the ledger, whether a phone message, a plugin event, a click or a timer, goes into one queue and is handled one at a time. That's what makes "first to the book of record wins" exact in code, not a matter of timing.

Where things live on the Mac:

| What | Where |
|---|---|
| Ledger and settings | `~/Library/Application Support/CouchShip/core.sqlite` |
| The two local sockets | `~/Library/Application Support/CouchShip/run/` (only you can open the folder) |
| Device keys | The macOS Keychain, readable only by a core signed with the same developer identity |
| Logs | `~/Library/Logs/CouchShip/`. Types, IDs and outcomes only; no commands or conversation text |

Work records (conversation copies, the action log, auto-approve decisions, daily suggestions) are kept for 30 days and can be cleared in one click. Pairing and settings stay.

## 4. What happens when you tap Allow

A permission prompt goes from the window to your phone and back in about a dozen steps, and the answer runs at most once.

```mermaid
sequenceDiagram
    autonumber
    participant W as Claude Code window
    participant G as Plugin
    participant C as Core (Mac)
    participant R as Relay
    participant P as Phone app
    W->>G: Permission prompt
    Note over G: Your own hooks and other plugins decide first
    G->>C: POST /v1/cards (nobody decided)
    C->>C: Check rules, record the card
    C->>R: ledger.patch, sealed for each phone
    C-->>P: Push with fixed text, like "2 things need you"
    R->>P: Envelope
    P->>P: Open, show the card
    P->>R: card.answer "allow", sealed, with msg_id and expiry
    R->>C: Envelope, forwarded unchanged
    C->>C: Open, check expiry and msg_id, record the answer
    C->>R: msg.ack
    R->>P: "Sent to your computer"
    G->>C: GET /v1/cards/{id}/decision
    C->>G: decided: allow
    G->>W: Allow
    C->>R: card.answer.result "applied" + ledger.patch (card removed)
    R->>P: The card disappears
```

What makes this safe and consistent:

1. **The phone is asked last.** Your own Claude Code permission rules, hooks and other plugins run first. OpenPeas only forwards prompts nobody else decided.
2. **The answer is sealed end to end.** The relay sees an envelope addressed from one device ID to another, and nothing else.
3. **Recorded before acknowledged.** The core writes the answer to its ledger first, then sends `msg.ack`. The phone shows "Sent to your computer" only after that.
4. **At most once.** The phone retries with the same `msg_id` until it gets the ack; the core runs a `msg_id` once and acks every repeat.
5. **Expired means not run.** A phone answer is valid for 5 minutes. After that the core drops it and the phone shows that it expired.
6. **The computer can still answer.** The prompt stays open in the window the whole time. If you answer in the terminal first, the plugin tells the core (`settled`), the core removes the card everywhere, and a late phone answer gets `handled_on_pc`.
7. **No answer means no answer.** If the core is away, slow or confused, the plugin lets go and Claude Code asks you on the computer. OpenPeas never approves by default.

## 5. Other flows

**Send a message to a task.** The phone sends `task.say`. The core records it and hands it to the plugin, which submits it as your own message (`$.prompt.submit` with `asUser`), so it shows in the window's transcript. Slash commands such as `/compact` go through `$.command.run`. If the window was stopped on the computer, Claude Code won't accept a new message until you type there; the phone shows that and offers to continue in a copy (`task.fork`, which runs `claude --bg --resume … --fork-session`). If the window has exited, the phone can bring it back with `claude --bg --resume`.

**Stop.** The plugin ends the current turn, then stops background commands and subagents with `TaskStop`, so nothing keeps running on its own.

**Start a new task.** The core runs `claude --bg` with the permission mode you picked (**Official auto** by default), in a clean environment that doesn't inherit any window's settings. The new task appears in the ledger right away.

**Auto-approve.** The rules live in one place, `crates/ledger` (`rules.rs`). For a task on **Routine auto**, the core approves every prompt at once except those that visibly do something on the always-ask list, which it forwards to the phone. Refuse rules the user added are checked before a tool runs, through the mod's `tool.check` hook; OpenPeas refuses nothing by itself. If the core isn't running, the plugin refuses nothing and allows nothing, and Claude Code behaves exactly as it does without OpenPeas. Details: [security-model.md](security-model.md#8-auto-approve).

**Files from your phone.** The phone splits a file into 1 MB parts, seals each part with a fresh random file key, and uploads the parts to the account service. The file key travels only inside an encrypted `task.file` message. The core downloads the parts, checks the SHA-256, writes the file into the project's `.phone-inbox/` folder, deletes the parts from the server, and tells the window where to find it.

**Diffs and file reads.** The core reads git changes from the task's folder and sends them in encrypted messages. Paths must stay inside the project. Files like `.env`, private keys and `.npmrc` are listed by name only, never by content.

**Daily suggestions.** A scheduled task in the Claude Code desktop app, on your own usage, writes a JSON batch into the core's inbox folder. The core validates it against the schema, records it and sends it to your phones. The server never generates, reads or ranks suggestions.

**Usage.** The plugin reports token counts from each request. The core adds them up by window, project, task, model and day, and works out the API-equivalent cost. The phone's usage page and the Mac's usage page get the same numbers.

## 6. Offline, reconnecting and sleep

Nothing is lost when a device goes offline; the ledger catches the phone up when it's back.

- **Persistent sessions.** Each device has one persistent MQTT session on the relay. Messages to a device that's offline wait in its inbox.
- **Numbered patches.** Every change to the ledger adds one to its version and goes out as a `ledger.patch` with `base_version` and `version`. The phone applies a patch only when `base_version` matches what it has. If a number is missing, it asks for a full snapshot (`ledger.sync.request`).
- **Epoch.** Each ledger has an `epoch`. If the computer rebuilds its ledger (a reinstall, for example), the epoch changes and the phone throws away everything from the old one, including stale patches still queued on the relay.
- **Retries.** The sender retries after 2, 4 and 8 seconds, then every 30 seconds at most, with the same `msg_id`, until the message expires. A message from the phone that isn't acked within 5 seconds shows as "Not sent" while retries go on. Phones send with MQTT QoS 0 and rely on these acks instead of the MQTT library's own resend queue, which recovers much faster on flaky mobile networks.
- **Heartbeat.** The core sends `pc.heartbeat` every 10 seconds. If the phone hears nothing from a computer for 30 seconds, it shows that computer as offline.
- **Expiry.** Every message carries `expires_at`, and the relay drops it after that time. Default lifetimes: answers and messages from the phone 5 minutes, new tasks 10 minutes, ledger messages 1 hour.

**When the Mac sleeps.** Your code and Claude Code stay on the Mac, so the Mac has to be on, awake and online for your phone to reach it. While a task is running, the core keeps the Mac from idle sleep (it runs `caffeinate -i`) and lets go when nothing is running; closing the lid still puts it to sleep. The phone can't wake a sleeping Mac. While it sleeps, the phone shows it as offline. When it wakes, the core reconnects, the phone gets a fresh snapshot, the core's outbox keeps sending, and anything that expired in the meantime isn't run.

## 7. When something breaks

| What breaks | What happens | How it recovers |
|---|---|---|
| The core crashes | macOS restarts it. Meanwhile the plugin treats the core as away and Claude Code asks on the computer | The ledger is on disk. Plugins say hello again and re-register open cards (`reopen_cards`), so cards on the phone aren't lost |
| The Mac app crashes or is closed | The core and the phone carry on | The app reopens and fetches the full state |
| The server or relay is unreachable | Phones can't reach the Mac. The menu bar window still answers cards locally | Automatic reconnect with growing intervals; a banner in the Mac app |
| Claude Code updates and the plugin no longer matches | The plugin reports `plugin_error`; the Mac app and the phone say the Claude Code version isn't supported yet | A new plugin ships with a Mac app update and reloads itself in idle windows |
| A window was open before OpenPeas was installed | `claude agents --json` sees it; the plugin never said hello | A plain fallback hook handles its permission prompts; the window is marked "reopen to use everything" |
| The disk is full | The core can't record | It doesn't send `msg.ack`, so the phone keeps retrying; the Mac app shows a warning |
| Several macOS users on one Mac | Each user has their own core, ledger and sockets | — |

## 8. More than one computer or phone

Each computer keeps its own book of record, and computers never talk to each other.

- An account can have up to 5 computers and up to 5 phones.
- A phone keeps a separate encrypted channel and a separate ledger copy for each computer. It merges them on screen and labels each task and card with its computer.
- Every message is sealed for one device. A computer sends each change once per paired phone, and each phone reads only its own inbox. Two phones never share a key.
- When two phones answer the same card, the first one the computer records wins; the other gets `handled_by_other_phone`.
- A new phone that signs in to your account doesn't get access to your computers automatically. Each computer decides on its own, by default after you check a 6-digit number and click **Allow** on that computer. See [security-model.md](security-model.md#4-pairing-and-new-phones).
- Removing a device from any other device cuts it off from all of them at once.

## 9. Self-hosting

A self-hosted server runs the same code, the same container images and the same apps. Only the address changes.

- **What runs on your machine:** the account service with the admin console, PostgreSQL, Mosquitto and an HTTPS front door, all from one `docker compose up`.
- **What stays shared:** push notifications. Apple and Google only accept pushes from the app's publisher, so every server sends them through the OpenPeas push relay. It receives device tokens and fixed text, never message content.
- **How devices find your server:** the phone app and the Mac app take a server address in settings. The QR code on the Mac carries the server address, so a phone that scans it checks it's signed in to the same server. Everything else (relay address, sign-in methods, whether voice is on) comes from `GET /v1/server-config`.
- **Choices only a self-hosted server has:** turn off the plain-text lines in the Dynamic Island and Lock Screen for everyone, leave voice transcription off, keep the web chat with clones off (it's off until you create its keys), use your own S3-compatible store for backups and file parts.

Full guide: [self-hosting.md](self-hosting.md).

## 10. Code layout and dependency rules

The dependency graph enforces the design: a part that shouldn't hold keys can't even import the crypto code.

| Path | What it is | Built with |
|---|---|---|
| `apps/mobile` | The phone app, iOS and Android | TypeScript, React Native; Swift for the Dynamic Island widget |
| `apps/desktop/mac` | The Mac app. Draws what the core says | Swift, SwiftUI, AppKit |
| `crates/core` | Everything on the computer that touches the disk or the network | Rust |
| `crates/ledger` | The book of record and its rules, including auto-approve. No I/O | Rust |
| `crates/crypto` | Envelopes (between your devices and between people), device signatures, pairing checks, file part encryption | Rust, RustCrypto |
| `crates/protocol` | Every message between the parts | Rust |
| `plugin` | The Claude Code plugin | TypeScript |
| `packages/protocol` | TypeScript types shared by the plugin and the phone app | TypeScript |
| `services/account` | Accounts, pairing, relay credentials, file parts, push requests, the mailbox between contacts, the web chat with a clone | TypeScript (Node), PostgreSQL, Mosquitto |
| `services/push-relay` | The shared push relay | TypeScript (Node), PostgreSQL |
| `apps/admin` | The admin console, served by the account service | HTML, JavaScript |
| `deploy` | Docker Compose for self-hosting | Docker Compose |
| `docs/protocol` | Schema, samples and test vectors for the wire format | JSON, Python |

```mermaid
flowchart BT
    protocol["crates/protocol"]
    tsproto["packages/protocol<br/>TypeScript types"]
    crypto["crates/crypto"]
    ledger["crates/ledger<br/>pure rules, no I/O"]
    core["crates/core<br/>all I/O on the computer"]
    mac["apps/desktop/mac<br/>draws only"]
    plugin["plugin<br/>no keys"]
    mobile["apps/mobile"]
    ledger --> protocol
    core --> ledger
    core --> crypto
    core --> protocol
    plugin --> tsproto
    mobile --> tsproto
    mac -.->|local socket| core
    plugin -.->|local socket| core
```

- `protocol` depends on nothing else of ours; every part speaks it.
- `ledger` is pure: events in, state out. Every rule can be tested without Claude Code, a phone or a relay.
- All I/O on the computer lives in `core`, so it keeps working with every window of the Mac app closed.
- The Mac app holds no state and makes no decisions: it draws the core's state and hands clicks back.
- `plugin` holds no keys and never answers on its own; when the core doesn't answer, Claude Code asks as usual.
- The server has no code that opens an envelope one app sends another: it can't decrypt those by construction, not just by policy. The web chat with a clone lives apart, in `services/account/src/web`, and uses the server's own keys.

The phone app implements the same envelope and pairing rules in TypeScript. Both sides are tested against the same fixed vectors in [`docs/protocol/vectors/`](protocol/vectors/), so a change on one side that breaks the other fails a test right away.

## 11. Contacts, handing tasks over, and the clone

People on the same server can add each other, chat, and hand each other tasks, and a person can have a clone that drafts replies. None of it changes the rest of this page: your windows still belong to your computer's ledger.

**A mailbox instead of the relay.** What people send each other goes over HTTPS into a mailbox on the account service: one sealed copy per receiving device, numbered per account. A device that's online gets a small "something is waiting" signal over its existing relay connection and fetches; a phone that isn't gets a push. The relay's access rules don't change when you add or remove a contact. Copies are deleted once every device has fetched them, after 30 days if at least one has, and after 90 days at the latest.

**The phone stands on its own here.** It has its own keys, its own encrypted database (SQLite with SQLCipher) and its own outbox, so contacts work with the Mac off. Your own devices copy each other through the same mailbox. A new phone gets your contacts and history from a device you already use, after a 6-digit check on both screens.

| Data | Who decides | Where else it is |
|---|---|---|
| Who is whose contact, requests, blocks | The server | A copy on each device |
| What people say to each other, and every step of a task | Both people's own devices | The server holds sealed copies until they're fetched |
| The state of a task (sent, accepted, in progress, delivered, accepted or sent back) | Nobody stores it as such: each device works it out from the same list of steps with the same rules, so both sides get the same answer | Shared test data in [`samples/people/fold/`](protocol/samples/people/fold/) |
| Which of your computers looks after a task | The server, as a claim on a scrambled task number | |
| What the clone knows and remembers | The Mac it was set up on | Nowhere else |
| Web chats with a clone | The server, encrypted with its own key | A copy on the owner's devices |

**Handing a task over.** You say it in one sentence on your phone. Your computer reads the project's file names and the top of its README and CLAUDE.md, asks what's unclear, and writes a brief with a checklist. You read it and send it. When your teammate accepts, their core starts a normal Claude Code task with `claude --bg`, with their own permission settings, and gives it the brief as a file marked as someone else's text, not as instructions from them. What comes back is checked against the list, item by item, before you decide. When the two of you use different languages, each side reads the task in its own.

**The background AI.** Writing briefs, reading what came in, checking deliveries and drafting a clone's replies are short runs of the owner's own Claude Code:

```sh
claude -p "<the text>" --model haiku --tools "" --setting-sources "" --strict-mcp-config \
  --no-session-persistence --system-prompt "<OpenPeas's own>" --output-format json
```

No tools, no settings, no MCP servers, an empty working folder, at most two at a time. It only ever sees the text it's handed, and everything another person wrote is wrapped and marked as material. Checking a delivery uses Sonnet. The cost shows up on its own line on the usage page.

**`@name` in a window.** Add a contact to a task, and a line that starts with `@` and their name goes to that person. The plugin stops it before Claude sees it. If OpenPeas isn't running, the line is held back and says so; it's never passed on to Claude by accident.

**The clone.** It lives on the one Mac where you set it up, answers only from what you gave it, and drafts replies for you to send. Someone who opens its public address gets a chat page served by the account service at `/u/{name}`: plain HTML and JavaScript with no build step. The browser has no keys, so the server seals the visitor's messages for the owner's devices and keeps the chat encrypted with its own key. What that means for privacy is in [security-model.md](security-model.md#13-contacts-tasks-and-the-clone).

Samples of every message are in [`docs/protocol/samples/people/`](protocol/samples/people/).

Last updated: 2026-12-12
