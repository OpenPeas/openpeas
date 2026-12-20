<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="OpenPeas app icon: two peas side by side in a green square"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>The best AI assistant you could ask for is the computer you already own.</strong></p>

<p align="center">Put your computer to work: your AI clone lands clients, quotes the job and gets it done. You get paid.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><strong>English</strong> · <a href="README.zh-Hans.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

<p align="center">
  <a href="https://openpeas.com/">Website</a> ·
  <a href="#quick-start">Download</a> ·
  <a href="docs/">Docs</a> ·
  <a href="#self-host-the-server">Self-host</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-en.svg" height="44" alt="Download on the App Store"></a>&nbsp;&nbsp;<a href="https://openpeas.com/download"><img src=".github/assets/mac-download-en.svg" height="44" alt="Download OpenPeas for Mac"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy scans your code and asks your clone for an ordering page for her bakery. Your clone quotes $1,620 from your price list and she says let’s do it. You tap View and Accept on your phone, Claude Code on your Mac starts building it, and the phone follows along from 0 of 4 to 2 of 4"></p>

**OpenPeas is an open-source AI clone that works for you and makes you money. People who reach out talk to your clone: it finds out what they need, quotes from your price list and lines up the job. Tap Accept on your phone, and Claude Code on your computer does the work. From your phone you also run every Claude Code session on that computer: send tasks, follow progress, make the decisions. And you and your contacts can hand work to each other.** OpenPeas is an independent product, not made by Anthropic.

OpenPeas is an iPhone app plus a Mac app. Claude Code runs on your Mac under your own account, and the Mac app is the bridge between your phone and your Claude Code windows (sessions). Your stuff stays on your computer; nothing moves to a cloud machine, and the phone and the server only carry encrypted messages. The phone app, the Mac app, the Claude Code plugin and the server are all open source, and you can run the server yourself.

## Why OpenPeas

Your files, your apps, your ideas and your unfinished work are already on your computer. OpenPeas lets you hand that work straight to the AI on that computer:

- **It brings in work for you.** Your digital clone knows your habits, your work, your business and your prices. Anyone with your link can talk to it, any time of day: it introduces you, finds out what they need and quotes from your price list (the quote says it's subject to your confirmation). You decide what goes out.
- **Your computer does the job.** Tap Accept on a job, or say what you need on your phone, and a Claude Code window opens on your computer to do it. One thing or ten, all at the same time.
- **When it needs a decision, it finds you.** Permission prompts, questions and plans from every window land in one list on your phone. Answer with a tap instead of digging through windows.
- **Hand work to people you know.** Chat with your contacts and hand them a task. The AI on both sides pitches in: yours spells out what's needed, theirs does the work and hands it back, and you check the result item by item.

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="Three Claude Code windows each stop to ask something, and every request lands in one list on the phone"></p>

> [!TIP]
> **Who it's for:** freelancers, studios and small businesses who want an AI clone to take on clients and a computer that does the work; and anyone who wants Claude Code on their own computer to work like an AI assistant and keep things moving when they step away.
> **Who it's not for:** if you use one session at a time and just want to check in now and then, Anthropic's own [Remote Control](https://code.claude.com/docs/en/remote-control) is enough. You don't need another app.

## What you can do from your phone

From your phone you can send Claude Code tasks, answer every window's permission prompts, see how far each task has gotten and what's worth doing today, and chat with your contacts and hand them work. The Mac app does all of this too, and both always show the same thing: answer on one, and the other updates right away.

### Send Claude Code a task from your phone

Say what you want in a sentence and pick a project. OpenPeas opens a Claude Code window on your computer to do it, on its own branch by default. The modes are Claude Code's own: **Auto**, **Manual**, **Accept edits**, **Plan** and **Bypass permissions**. It starts with whichever you used last, and you can switch any time after it starts. You can also pick the model and thinking effort for the task. Both default to whatever you used last, and the screen always shows which ones the task will use. Once it's running, you can change them in its details, for that task only.

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="Sending Claude Code a new task from the phone: project tigers-carpool, mode Auto, type what it should do, tap Send and the task starts on the Mac"></p>

### Approve permission prompts from every window in one list

Permission prompts, questions and plan approvals from all your windows go into one list called **Needs input**. Each card says which window it's from and what it wants to do, with the full command. Tap **Allow** or **Deny** and the window keeps going; the same card disappears from your Mac at the same moment. When a window is waiting on you, you get a push notification with none of the details in it.

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="On the phone, answer a question from one Claude Code window and the card closes; then open a plan another window wrote and approve it"></p>

### See where every task stands

Each task shows what it's doing right now, which step it's on and which files it changed. When Claude asks whether to merge or ship, you can answer from your phone. Leave a long task running overnight and check the results from bed in the morning.

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="One task's step list on the phone: a step gets checked off, the next one starts and 2/5 becomes 3/5"></p>

### See what to do today

At the bottom of the home screen are today's suggestions: up to 10, based on your recent work, with the 3 most important first. Each one says why. Nothing happens until you tap **Start**. Each also has **Later** (it waits under **For later** until you deal with it) and **Ignore**. If it's something Claude can't help with, **Start** becomes **Done**. The suggestions get better the more you use them: your taps, an optional reason (like **Not right**) and anything you write in **Tell Claude** all go to Claude the next time it makes suggestions. Claude also keeps a few notes under **Your habits**, which you can read and delete in Settings. [How it learns from your feedback](https://openpeas.com/learn/make-claude-code-learn-from-feedback). The top of the home screen always shows how much of your 5-hour and weekly limits is left.

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="Today's suggestions at the bottom of the home screen: tap Start on the first one (find out why checkout got 2.7x slower), a new task opens with the text already written, send it and it starts running"></p>

### Answer from the Dynamic Island and Lock Screen

When something needs you, OpenPeas shows up in the iPhone's Dynamic Island and on the Lock Screen. Long-press it to tap **Allow** or **Deny** without opening the app. The Lock Screen only shows how many things are waiting, with **Open**; it never says what they are.

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="Outside the app, the Dynamic Island shows 3 things waiting; long-press to expand it, tap Allow on the TestFlight upload and it drops to 2 with a question up next"></p>

### Send a screenshot, or stop a task

Send a window a photo, screenshot, video or any other file, up to 100 MB. The window is told it may only look at it, not edit or delete it. One tap on **■ Stop** stops the task on your computer, background commands included. Rather not type? Tap the mic and talk. Your words show up as text in the message box, and you send them once they look right.

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="In the widget task, send a screenshot from the phone: at 6 PM the home screen widget still shows last night's dinner. The screenshot reaches the Mac, and Claude looks at it and explains why the 4 PM refresh didn't happen"></p>

### Chat with a teammate and hand them a task

Add someone by email or by scanning their code. Once they accept, you can chat, send photos and files, and hand each other work. Say what you need in a sentence: the AI on your own computer looks at the project, asks you about anything unclear and writes a brief with a checklist of what "done" means. You read it before it goes out. When the other person taps **Accept**, Claude Code on their Mac does the work, and you check what comes back item by item. You can also add a contact to a task: type `@` and their name, on the phone or in a Claude Code terminal window, and that message goes to them instead of Claude.

Contacts work on both the phone and the Mac; writing briefs and doing the work happen on the Mac.

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="In a chat with Jordan Reed, the AI on your Mac has written a brief: hide pantry items you already have from the shopping list, with what counts as done. Read it and send it to Jordan; when Jordan hands it back, check it item by item, each one already checked by your AI"></p>

### Let your clone greet the people who reach out

Give people a link, `openpeas.com/u/` plus a name you pick, and they can reach you from a browser with no app to install. Your clone is the AI on your Mac, and it answers based on what you've told it. It drafts each reply and shows it to you first; nothing goes out until you tap **Send**. Visitors are told they're talking to an AI, and you can see the whole conversation. Set it up on the Mac in **Settings** › **Your clone**. These web chats aren't end-to-end encrypted; [here's what that means](#what-the-server-can-and-cant-see).

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="Someone reaches you through your web link and asks whether the website can launch next weekend. Your clone drafts a reply, and it goes out only when you tap Send"></p>

### On your Mac: every Claude Code session in the menu bar

OpenPeas lives in the Mac menu bar. When something needs you, the icon shows how many; click it to answer. The main window shows the code each task changed and holds every setting. While you're at your computer, your phone stays quiet; it only buzzes once you walk away. Notifications on the Mac show only the task name, so sharing your screen is safe.

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="A notification on the Mac reads &quot;Ship 2.4 to TestFlight needs you&quot; and the OpenPeas menu bar icon shows 3; open the menu bar window, click Allow on the upload and it drops to 2"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="The OpenPeas main window on the Mac: click Allow on a card on the left, and that task's Claude Code terminal on the right keeps going"></p>

**Light on your Mac.** With 23 Claude Code windows open and only the menu bar icon showing, the OpenPeas app used near-zero CPU and 22 MB of memory, and its background service about 2.6% CPU and 46 MB. Only changes travel between the two, hidden windows stop refreshing, and large items, like a task's diff, load only when you open them. The tests set speed and memory ceilings, so any change that makes OpenPeas slower or heavier fails them.

More on each feature: [features on the website](https://openpeas.com/features/).

## How OpenPeas works

OpenPeas connects your phone to the Claude Code windows on your computer through an end-to-end encrypted relay. Claude Code still runs on your own computer, under your own account. OpenPeas adds four parts around it, and each part has one job.

```mermaid
flowchart LR
    phone["Phone app<br/>iPhone · iPad"]
    relay["Relay<br/>MQTT over WebSocket<br/>ciphertext only"]
    core["OpenPeas for Mac<br/>Rust core<br/>source of truth"]
    plugin["OpenPeas plugin<br/>loaded in every window"]
    cc["Claude Code windows<br/>desktop app or terminal"]

    phone <-->|end-to-end encrypted| relay
    relay <-->|outbound connection only| core
    core <-->|local socket| plugin
    plugin <--> cc
```

| Part | What it does | What it never does |
|---|---|---|
| **Claude Code windows** | Do the actual work on your computer, as usual. | — |
| **Plugin** | Runs inside every Claude Code window. Reports what the window is doing and hands your answers back to it. | Hold keys, or answer on your behalf. If the Mac app doesn't reply, it steps aside and Claude Code asks you on the computer. |
| **Mac app** | The source of truth: every window, task, card and setting. Connects to the relay, encrypts and decrypts, opens new Claude Code windows. A Rust core runs in the background; a Swift app draws the menu bar window and the main window. | Send anything readable to the server. |
| **Relay** | Carries encrypted messages between your phone and your Mac, and between you and your contacts. Handles accounts and push notifications. | Read those messages. It has no keys. |
| **Phone app** | Shows what the Mac app says and sends your answers back. Keeps your chats with contacts. | Decide anything about your windows on its own. |

**Every fact has one owner.** The Mac app is the source of truth, the plugin reports and acts, the relay forwards, and the phone shows and sends. If your phone and your Mac answer the same card at once, whichever reaches the Mac app first wins, and the other side shows who handled it.

**Contacts are the one thing your phone keeps on its own.** Messages between people are encrypted separately for each of the other person's devices and wait in a mailbox on the server until they're picked up. Your phone sends and receives them itself and stores them in an encrypted database, whether your Mac is on or not. Writing a brief, checking delivered work and drafting your clone's replies need the Mac, because that's where Claude runs.

**What happens when you tap Allow on your phone:**

```mermaid
sequenceDiagram
    autonumber
    participant P as Phone app
    participant R as Relay
    participant M as OpenPeas for Mac
    participant W as Claude Code window
    W->>M: Permission prompt (through the plugin)
    M->>R: Encrypted card
    R->>P: Encrypted card, plus a push with fixed text
    P->>P: Decrypt and show the card
    P->>R: Encrypted "Allow", with an ID and an expiry time
    R->>M: Forwarded unchanged
    M->>M: Decrypt, check it's not expired or a repeat, record it
    M->>W: Allow (through the plugin)
    M->>R: Encrypted update: card handled
    R->>P: The card disappears on the phone
```

**Your code never leaves your computer.** The phone and the server only carry messages. That's also why your Mac has to be on, awake and online for your phone to reach it. While a task is running, OpenPeas keeps the Mac from sleeping (closing the lid still puts it to sleep).

Full design: [docs/architecture.md](docs/architecture.md). Message format and test vectors: [docs/protocol.md](docs/protocol.md). The version for everyone: [how OpenPeas works](https://openpeas.com/open-source#how-it-works).

## Security and privacy

OpenPeas is end-to-end encrypted, never touches your Claude login and never treats silence as a yes. Approving a command on your phone means running it on your computer, so OpenPeas sticks to three rules: use only documented interfaces, leave the important calls to you and make sure no one can pose as you.

### End-to-end encryption

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="A message is encrypted on the phone, crosses the OpenPeas server as scrambled text and is decrypted only on the Mac"></p>

- **Standard algorithms, nothing homemade:** X25519 key agreement with HKDF-SHA256 and AES-256-GCM. Each device signs with Ed25519.
- **Private keys never leave the device.** They live in the iOS or macOS Keychain and never pass through the server.
- **The server can't swap out the encryption.** The encryption code ships inside the apps and is never downloaded from the server. For anything sent between your devices, or between you and your contacts, the server has no code that could decrypt it.
- **No replays.** Every command carries an ID and a timestamp. It runs at most once, and an expired command never runs.
- **Same for contacts.** Each device has a separate set of keys for talking to people. Your account signs the list of your devices, so if a device is added behind your back, your contacts won't trust it. When you add someone by scanning their code, the app also checks that the server didn't swap their keys.

Source: [`crates/crypto`](crates/crypto). The phone runs the same scheme in TypeScript, and both sides are checked against the same test vectors in [`docs/protocol/vectors/`](docs/protocol/vectors/).

### Pairing and new phones

- **Scan to connect.** Your Mac shows a QR code that holds its public key. Scan it with the phone app, and that Mac joins your account. The code changes every 5 minutes. After pairing, the Mac shows whose account it joined; if that's wrong, click **Not me, disconnect**.
- **A stolen password isn't enough.** When a new phone signs in to your account, it can't use your Mac until you click **Allow** on the Mac. Both screens show the same 6-digit number first so you can compare. This setting, **New phones need my OK**, is on by default.
- **Remove any device from any other.** A removed phone is disconnected right away.

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="A new phone signs in; the Mac asks whether to allow it, and both show the same 6-digit number to compare"></p>

> [!NOTE]
> **Where you still trust the server.** End-to-end encryption protects what's in your messages. In two cases, a phone still gets a public key from the server: if you turn off **New phones need my OK**, and when you add a new Mac and leave your account's other phones checked so they can use it too (those phones never scanned its code themselves). Once a phone has scanned a Mac's QR code itself, it no longer relies on the server for that Mac's key. If you don't want to trust our server at all, [run your own](#self-host-the-server).

### What the server can and can't see

| The server stores | The server can't see |
|---|---|
| Your sign-in email (encrypted at rest) and how you sign in | Your code and changes |
| Which devices are on your account, and their public keys | The commands your windows want to run |
| Device tokens for push notifications | Your conversations with Claude |
| Messages not yet delivered: encrypted, deleted once delivered, kept 7 days at most | Photos and files you send to a window |
| When you signed in, added a device or came online | Your daily suggestions and your feedback on them |
| Your password, only as a scrypt hash | Your Claude account and login |
| Who your contacts are, and when and how much you message each other | What you and your contacts write, send and hand off in the app, and the name and photo you show them |
| If you pick a public address for your clone: that name, plus your public name, photo and intro | What your clone knows about you and remembers about the people who reach out. That stays on your Mac |
| Web chats with your clone and the files in them, encrypted with a key the server holds | |

Regular push notifications use fixed text only, like "2 things need you" or "You have a new message." They never include project names, commands or file names, and you can't approve anything from a regular notification.

> [!IMPORTANT]
> **Exception 1: the Dynamic Island and Lock Screen.** When the app isn't open, Apple's push service is the only way to update them. So a few short bits of text pass through Apple and our push relay in plain text: the task name, the computer name, one line about what needs your decision and roughly the first 60 characters of the command. A command that looks like it contains a password, key or token isn't sent at all. Full commands, code, plans, conversations and files never go through push. You can turn this off in the app under **Me**, and a self-hosted server can turn it off for everyone.

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="The expanded Dynamic Island: on the left, the short bits of text that pass through Apple and the push relay in plain text; on the right, what never goes into a push"></p>

> [!IMPORTANT]
> **Exception 2: voice input.** When you dictate, the recording has to be transcribed first, so this part isn't end-to-end encrypted: the recording goes through our server to Soniox, a speech-to-text service. Our server keeps it in memory only while it's being transcribed and never writes it to disk or logs. Soniox deletes it as soon as it's done and doesn't train on it. Your computer gets only the text, encrypted like anything you type. If you only type, none of this happens. A self-hosted server can use a different service or turn voice off.

> [!IMPORTANT]
> **Exception 3: chatting with a clone on the web.** A browser can't store keys the way the apps do, so these chats aren't end-to-end encrypted. The server stores them encrypted, but it holds the key, so it can read them. That way both sides can reopen the chat from any browser. Files shared there work the same way. If you never pick a public address and never reach out to someone else's clone, none of this applies, and chats between contacts in the app are never part of it.

### Built only on documented Claude Code interfaces

OpenPeas connects to Claude Code only in ways Anthropic documents. You keep your own account and an unmodified Claude Code.

| What OpenPeas does | The documented interface it uses |
|---|---|
| See what each window is doing, and hand your answers back | [Plugins](https://code.claude.com/docs/en/plugins), [mods](https://code.claude.com/docs/en/plugins/mods/overview) and [hooks](https://code.claude.com/docs/en/hooks) |
| List running windows | `claude agents --json` ([Agent view](https://code.claude.com/docs/en/agent-view)) |
| Start a new task from your phone | `claude --bg --name` (the first line you write becomes the session's name, in the desktop app too) |
| Show tasks you ran before installing OpenPeas (and a task's conversation when you open it); list the models, built-in slash commands and helpers your Claude Code offers | The [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) bundled in the Mac app (Apple silicon): `listSessions`, `getSessionMessages` (read when you open a task, never stored), `supportedModels`, `supportedCommands`, `supportedAgents` |
| Daily suggestions | Your own Claude Code, run with [`claude -p`](https://code.claude.com/docs/en/headless) a while after you step away from the Mac, counting against your own Claude plan. On by default; you can turn it off. Each run gets your recent work, **Your habits** and what you did with suggestions over the last 30 days, all of it stored only on your Mac |
| Writing briefs, checking delivered work, drafting your clone's replies | `claude -p` again, counting against your own Claude plan, with every tool turned off: it sees only the text it's given |

<sub>Links checked on November 10, 2026.</sub>

**OpenPeas never:**

- reads, stores or forwards your Claude login;
- uses undocumented interfaces or reads Claude Code's internal files;
- clicks through the Claude Code interface for you;
- calls an AI model itself (the one exception is turning voice into text, above);
- adds its own "skip all permissions" switch. (Bypass permissions is an official Claude Code mode, and you have to enable it in Claude first.)

**Never in the way.** Your own Claude Code permission rules apply first; your phone is asked only about what those rules leave undecided. If OpenPeas is closed, broken or offline, Claude Code asks you on the computer as usual. Nothing counts as approved just because no one answered.

### Permission modes

OpenPeas uses Claude Code's official permission modes, with the same names and meanings: **Auto** (Claude Code decides what to allow), **Manual** (asks you before changing anything), **Accept edits** (edits files without asking, asks about everything else), **Plan** (writes a plan first and starts only after you approve), and **Bypass permissions** (never asks; you have to enable it in Claude first). New tasks use the mode you picked last. If you've never picked one, they use the mode of the most recent window on that computer, and otherwise Auto. Once a task is running, you can switch modes from your phone or Mac at any time, and that changes the mode of the actual window on your computer.

OpenPeas doesn't refuse any command or add limits of its own. Claude Code and your own permission rules decide what's allowed, and anything that needs you is sent to your phone.

Report a vulnerability: [SECURITY.md](SECURITY.md). Full security model: [docs/security-model.md](docs/security-model.md). The version for everyone: [security](https://openpeas.com/security) and [privacy](https://openpeas.com/privacy) on the website.

## How it compares

If you want to run a bunch of Claude Code windows on your Mac from your phone, plus a clone that greets people for you and a way to hand work back and forth with your contacts, pick OpenPeas. For a single session, Anthropic's Remote Control is simpler. Here's how the common options compare.

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **Made by** | Independent, open source | Anthropic | Independent, open source (MIT) | You put it together |
| **What you install** | Phone app and Mac app | Nothing extra: the Claude app or a browser | Phone app and the `happy` command-line tool | An SSH app on the phone, tmux and a way to reach your computer (such as a VPN) |
| **Which sessions** | Every Claude Code window on your Mac, desktop app or terminal | Sessions you turn it on for (`/remote-control`, or for all sessions in `/config`) | Sessions you start with `happy claude` in a terminal | Sessions running inside tmux |
| **Many windows at once** | One **Needs input** list for all of them | Server mode handles up to 32 sessions at once; otherwise you turn it on session by session | Not documented | One terminal at a time |
| **Push when a window needs you** | Yes | Yes | Not in the README | No |
| **Daily suggestions** | Yes | No | No | No |
| **Clone, contacts and handing off work** | Yes | No | No | No |
| **Where your data goes** | End-to-end encrypted, through our relay or your own | Through the Anthropic API over TLS; while connected, the transcript is stored on Anthropic's servers | End-to-end encrypted, through Happy's relay | Straight to your computer over SSH |
| **Self-host the server** | Yes | No | Yes (relay server in the repo) | Not needed |
| **Other coding agents** | No, Claude Code only | No | Yes, including Codex | Anything that runs in a terminal |
| **Computers** | Mac only in the first version | Wherever Claude Code runs | Wherever `happy` runs | Any machine you can SSH into |

**Which one should you use?**

- **One session, now and then:** use **Remote Control**. It's made by Anthropic, there's nothing extra to install and you may already have the Claude app on your phone.
- **Everything in your own hands, no third parties:** **SSH + tmux** works anywhere, but you're typing into a terminal on a small screen, with no notifications.
- **You want Claude Code on your Mac to be your AI assistant and keep going while you're away, with a clone and contacts too:** that's exactly what **OpenPeas** is for. It runs on the Mac (a Windows client is planned), not Linux, and it works only with Claude Code.

<sub>Facts about other tools come from their own docs and READMEs, checked on November 10, 2026. If anything is out of date, please [open an issue](https://github.com/OpenPeas/openpeas/issues). Longer comparisons: [vs Remote Control](https://openpeas.com/compare/couchship-vs-claude-code-remote-control), [vs Happy](https://openpeas.com/compare/couchship-vs-happy), [vs SSH + tmux](https://openpeas.com/compare/couchship-vs-ssh-tmux).</sub>

## Quick start

Three steps, about 5 minutes. No config files to edit, no developer tools to install.

1. **Install the phone app and sign in.** Get "OpenPeas" from the [App Store](https://apps.apple.com/app/openpeas/id6842396885). Sign in with Apple, Google or email. This is an OpenPeas account, not your Claude account.
2. **Install OpenPeas on your Mac.** [Download it](https://openpeas.com/download) and open it. It lists what it will add to Claude Code; click **Add**. There's no sign-in on the Mac.
3. **Scan the code on your Mac.** In the phone app, tap **Scan** and scan the QR code on your Mac. Done.

Don't have the phone app set up yet? After clicking **Add**, choose **Use on this Mac first**, and every window and decision shows up on your Mac right away. Connect a phone whenever you like: click **Connect phone** in the main window (or on its **Phone** page), in the menu bar window, or in the OpenPeas menu.

Claude Code windows that were already open before you installed OpenPeas need to be reopened once to get every feature. OpenPeas tells you which ones.

| You need | Version |
|---|---|
| iPhone and iPad | iOS 15.1 or later. The Dynamic Island and Lock Screen need iOS 17.2 or later. iPad uses the same app, with a layout that adapts to the screen. |
| Mac | macOS 14 or later, Apple silicon or Intel |
| Claude Code | 2.1.317 or later, desktop app or terminal, signed in with your own account |

The Mac app isn't on the Mac App Store, because App Store apps aren't allowed to start Claude Code. It's signed by us, notarized by Apple and updates itself.

Step-by-step guides: [install on your Mac](https://openpeas.com/guides/install-mac), [pair your phone](https://openpeas.com/guides/pair-phone), [your first task](https://openpeas.com/guides/first-task).

## Self-host the server

You can run the OpenPeas server yourself, from the same code we run, with a single `docker compose` file. Your accounts and messages stay on your own machine, and your phone and Mac connect to your server instead of ours.

```mermaid
flowchart LR
    subgraph yours["Your server (docker compose)"]
        account["Account service<br/>Node"]
        db[("PostgreSQL")]
        mqtt["Mosquitto<br/>MQTT broker"]
        s3[("Local volume or S3<br/>encrypted file parts")]
        account --- db
        account --- mqtt
        account --- s3
    end
    smtp["Your SMTP server<br/>sign-in emails"]
    push["OpenPeas push relay<br/>push tokens, no messages"]
    apns["Apple push service"]
    phone["Phone app"] <-->|end-to-end encrypted| mqtt
    mac["OpenPeas for Mac"] <-->|end-to-end encrypted| mqtt
    account --> smtp
    account -->|push type only| push --> apns
```

```sh
git clone https://github.com/OpenPeas/openpeas.git && cd openpeas/deploy
cp .env.example .env                    # your domain, an email for the HTTPS certificate, your SMTP server
docker compose up -d                    # HTTPS (Caddy), account service, PostgreSQL, relay, admin console
docker compose exec account couchship-admin create alice   # the first admin for https://your-domain/admin
```

**Point your devices at it.**

- **Mac:** enter your server's address in OpenPeas settings. From then on, the QR code carries that address.
- **Phone:** on the sign-in screen, tap **Use my own server** and scan the code on your Mac. No typing.

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="On the phone's sign-in screen, tap Use my own server and scan the code on the Mac; the self-hosted server's address fills in with no typing"></p>

**Push notifications still go through our push relay.** Apple only accepts pushes signed by the app's publisher, so a self-hosted server can't send them directly. The push relay is free, up to 10,000 notifications per server per day (ask us if you need more). It stores only what pushes need (device IDs and platforms, push tokens including Live Activity tokens, and counters that prevent abuse) and never stores messages; the [privacy policy](https://openpeas.com/legal/privacy-policy) lists how long each is kept. The Lock Screen text described above also passes through it; turn that off in your server config, and only counts get pushed.

**Contacts need no extra setup.** Chatting and handing off work are ready as soon as the server is up. Web chat with clones stays off until you give the server three keys of its own; the commands are in [section 3.5 of the guide](docs/self-hosting.md#35-contacts-and-clones).

**Admin console.** Your server comes with a web admin console: find, suspend or delete accounts, remove devices, change device limits, take down a page a clone made or a clone's public address, and see sign-ups and how many computers are online. Admins can't read messages or approve commands as a user. Every admin action is logged, and the log can't be edited.

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="The admin console on a self-hosted server: an account's details and devices, with no message content anywhere"></p>

The server is licensed under AGPL-3.0. Full guide, backups and upgrades: [docs/self-hosting.md](docs/self-hosting.md), plus the [self-hosting guide on the website](https://openpeas.com/guides/self-host-server).

## Repository layout and tech stack

Every part of OpenPeas is in this repository: the phone app in React Native, the Mac app in Swift, the core in Rust, the Claude Code plugin in TypeScript and the server in Node.

| Path | What it is | Built with |
|---|---|---|
| [`apps/mobile`](apps/mobile) | The phone app, for iPhone and iPad | TypeScript, React Native; Swift for the Dynamic Island widget |
| [`apps/desktop/mac`](apps/desktop/mac) | The Mac app: menu bar window, main window, pairing, notifications. Draws whatever the core says | Swift, SwiftUI, AppKit |
| [`crates/core`](crates/core) | The background runtime on the computer: storage, relay and account connections, local sockets for the plugin and the app, launching Claude Code | Rust |
| [`crates/ledger`](crates/ledger) | The source of truth and its rules: windows, tasks, cards, versions. No I/O | Rust |
| [`crates/crypto`](crates/crypto) | End-to-end envelopes, device signatures, pairing checks | Rust, RustCrypto |
| [`crates/protocol`](crates/protocol) | Every message between the parts | Rust |
| [`plugin`](plugin) | The Claude Code plugin, loaded in every window | TypeScript |
| [`packages/protocol`](packages/protocol) | TypeScript types shared by the plugin and the phone app | TypeScript |
| [`services/account`](services/account) | Accounts, pairing, relay credentials, encrypted file parts, push, the mailbox between contacts, web chat with clones | TypeScript (Node), PostgreSQL, Mosquitto |
| [`services/push-relay`](services/push-relay) | The push relay every server uses to reach Apple; stores push tokens, never messages | TypeScript (Node), PostgreSQL |
| [`apps/admin`](apps/admin) | The admin console web pages, served by the account service at `/admin` | HTML, JavaScript |
| [`deploy`](deploy) | Docker Compose for self-hosting: HTTPS proxy, database with backups, relay, monitoring | Docker Compose |
| [`docs`](docs) | Architecture, security model, protocol, self-hosting | Markdown |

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

These rules are enforced by the dependency graph, not by good intentions:

- `protocol` depends on nothing else of ours; every part speaks it.
- `ledger` is pure: events in, state out. Every rule can be tested without Claude Code, a phone or a relay.
- All I/O on the computer lives in `core`, so it keeps running with every Mac app window closed.
- The Mac app holds no state and makes no decisions: it draws the core's state and hands clicks back.
- `plugin` holds no keys and never answers on its own; when the core doesn't respond, Claude Code asks you as usual.
- The server has no code that can decrypt what the apps send each other: it can't by design, not just by policy. Web chat with clones is separate, lives in `services/account/src/web` and uses the server's own keys.

## Build from source

You can build all of OpenPeas on a Mac, and the iOS app and the Mac app can only be built there.

| Tool | Version |
|---|---|
| Node | 26 (see `.node-version`) |
| pnpm | 12 (`npm install -g pnpm@12`) |
| Rust | pinned in `rust-toolchain.toml` (install [rustup](https://rustup.rs) first) |
| Xcode | 27, with an iOS simulator |
| XcodeGen | latest (`brew install xcodegen`), generates the Mac app's Xcode project |
| CocoaPods | 1.17, through Bundler |
| PostgreSQL and Mosquitto | 16 and current, for the server tests |
| Claude Code | current |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **Phone app:** `cd apps/mobile && bundle install && cd ios && bundle exec pod install`, then run it from Xcode.
- **Mac app:** run `xcodegen` in `apps/desktop/mac`, then open `CouchShip.xcodeproj`; `sh apps/desktop/mac/scripts/test-all.sh` runs every Mac-side test. The core and the plugin build and test with just `cargo` and `node`; only the Mac app needs Xcode.
- **Server:** `cd services/account && npm ci && sh scripts/selfcheck.sh` runs every server test.

Native builds are heavy; 16 GB of RAM or more helps a lot. Real devices, push notifications and Sign in with Apple need your own Apple Developer account; everything else runs in the simulator.


## Roadmap

The first version supports iPhone and Mac; a Windows client is planned next.

**In the first version:** the iPhone app (which also runs on iPad), the Mac app, the Claude Code plugin, the relay and account service, contacts and handing off work, clones with web chat, self-hosting with an admin console, and six languages (English, Simplified Chinese, Japanese, Korean, French and Spanish).

| Status | What |
|---|---|
| Planned | Windows client. The Rust core is written to build on Windows; the Windows app comes after the Mac one. |
| Planned | Follow-ups, such as "remind me later," acceptance checks and an end-of-day wrap-up |
| Not decided | Linux client, HarmonyOS, Apple Watch |
| Not planned | Coding agents other than Claude Code |

Ideas are welcome in [Discussions](https://github.com/OpenPeas/openpeas/discussions/categories/ideas).

## FAQ

<details>
<summary><strong>Does OpenPeas need my Claude login or API key?</strong></summary>

No. OpenPeas never reads, stores or forwards your Claude login or API key. Claude Code keeps running on your computer under your own account, and OpenPeas connects to it only through interfaces Anthropic documents, such as plugins and hooks. Your OpenPeas account is separate from your Claude account. [More on the security page](https://openpeas.com/security).
</details>

<details>
<summary><strong>Does OpenPeas slow down my Mac?</strong></summary>

No. With 23 Claude Code windows open and only the menu bar icon showing, the OpenPeas app used near-zero CPU and 22 MB of memory, and its background service about 2.6% CPU and 46 MB. With the main window open, the app used about 78 MB. Inside each Claude Code window, the plugin adds about 0.05% to 0.1% CPU. See for yourself in Activity Monitor by searching for `couchship`.
</details>

<details>
<summary><strong>Do the daily suggestions get better over time?</strong></summary>

OpenPeas learns from what you do with its daily suggestions, so they get better the more you use them. Your Mac keeps the last 30 days of your taps (**Start**, **Done**, **Later**, **Ignore**, **Dismiss**), the reasons you pick and what you write in **Tell Claude**, and passes them to Claude the next time, along with rules for each: anything you finished or saved for later isn't suggested again as new, a suggestion you skip 3 days in a row moves down, and **Not right** makes Claude go back and check where it went wrong. Claude also keeps up to 10 notes under **Your habits**, which you can delete in Settings. **Where these come from** shows how many of your choices each run drew on. [How it learns from your feedback](https://openpeas.com/learn/make-claude-code-learn-from-feedback).
</details>

<details>
<summary><strong>Can OpenPeas see my code?</strong></summary>

No. OpenPeas encrypts your code, commands and conversations on your devices, and the OpenPeas server has no keys to open them. There are two exceptions: a few short lines in the iPhone's Dynamic Island and on the Lock Screen (the task name, what needs your decision, the start of a command), which you can turn off in the app; and voice input, where the recording goes through our server to Soniox, a speech-to-text service. Web chats with a clone are a different story: our server can read those. [What the server stores](#what-the-server-can-and-cant-see).
</details>

<details>
<summary><strong>How is OpenPeas different from Claude Code Remote Control?</strong></summary>

Claude Code Remote Control lets you pick up one Claude Code session on your phone or in a browser. OpenPeas handles a whole group of windows at once: everything that needs you is in one list, you can see how far each task has gotten and each day it suggests what to do next. It also gives you a clone that greets people for you and lets you hand work back and forth with your contacts. Remote Control is made by Anthropic and doesn't need a separate app. [Full comparison](#how-it-compares).
</details>

<details>
<summary><strong>Does using Claude Code from my phone use extra tokens?</strong></summary>

No. Following progress and tapping buttons in OpenPeas uses no tokens. A message you send to a window from your phone counts the same as typing it on your computer. A few features draw a little on your own Claude usage: daily suggestions (on by default, and you can turn them off), turning a question a window asks in plain text into a card you can tap, and, when you use them, handing off work and your clone's drafts. OpenPeas itself never calls an AI model, except to turn voice into text.
</details>

<details>
<summary><strong>Does my computer need to stay on to use Claude Code from my phone?</strong></summary>

Yes. Claude Code runs on your computer, so it stops when the computer sleeps, the lid closes or it shuts down. OpenPeas shows on your phone when the computer is offline. Answers you send in the meantime are delivered once it's back, and expired ones never run. While a task is running, OpenPeas keeps the Mac awake as long as the lid stays open. Chatting with contacts doesn't need the computer on.
</details>

<details>
<summary><strong>Does OpenPeas work with the Claude Code desktop app, or only the CLI?</strong></summary>

Both. The OpenPeas plugin loads into every Claude Code window on your Mac, whether it runs in the Claude desktop app or in a terminal. You need Claude Code 2.1.317 or later. Windows that were already open before you installed OpenPeas need to be reopened once.
</details>

<details>
<summary><strong>If my phone is lost or stolen, can someone control my computer?</strong></summary>

Not once you remove it. From another phone or your Mac, remove the lost phone from your OpenPeas account, and it can never reach your computer again. Its keys are locked in the phone's secure storage, and a removed device is disconnected right away.
</details>

<details>
<summary><strong>How are permissions handled for tasks I start from my phone?</strong></summary>

The same way Claude Code handles them. OpenPeas uses the official modes: Auto, Manual, Accept edits, Plan and Bypass permissions. It starts with the one you used last, and you can switch any time after the task starts. OpenPeas doesn't refuse any command or add limits of its own; anything that needs you is sent to your phone. [Permission modes](#permission-modes).
</details>

<details>
<summary><strong>Is OpenPeas open source? What license?</strong></summary>

Yes, OpenPeas is fully open source. The phone app, the Mac app, the plugin and the server are all in this repository. The server, including the push relay, is licensed under AGPL-3.0; the apps and the plugin under Apache-2.0.
</details>

<details>
<summary><strong>Is OpenPeas free?</strong></summary>

Yes, it's free, and the code is open source.
</details>

More questions: [the FAQ on the website](https://openpeas.com/faq).

## Contributing

Bug reports and ideas are welcome. We don't accept code pull requests; [CONTRIBUTING.md](CONTRIBUTING.md) explains why and how you can help instead. Questions go to [Discussions](https://github.com/OpenPeas/openpeas/discussions). Please follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## License, acknowledgments and disclaimer

**License.** Server and push relay: [AGPL-3.0](services/LICENSE). Phone app, Mac app and plugin: [Apache-2.0](LICENSE). Copyright © 2026 Contrarian Algorithms LLC.

**Acknowledgments.** OpenPeas is built on open-source work, including React Native, Tokio, Serde, the RustCrypto crates, rusqlite and SQLite, SQLCipher and op-sqlite, rumqttc, rustls, Fastify, PostgreSQL, Eclipse Mosquitto, noble-curves, and Sparkle. The full list, with each license, is in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

**Disclaimer.** OpenPeas is an independent product. It is not made, endorsed or sponsored by Anthropic. Claude and Claude Code are trademarks of Anthropic. Apple and the Apple logo are trademarks of Apple Inc., registered in the U.S. and other countries. App Store is a service mark of Apple Inc.

<sub>This README was last updated on December 17, 2026.</sub>
