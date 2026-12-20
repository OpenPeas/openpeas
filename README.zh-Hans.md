<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="OpenPeas 应用图标：绿色方块里并排两颗豆子"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>你理想的 AI 助理，就是你的电脑。</strong></p>

<p align="center">让你的电脑替你打工：AI 分身替你接客户、报价、把活干完，钱进你口袋。</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

<p align="center">
  <a href="https://openpeas.com/zh/">官网</a> ·
  <a href="#快速上手">下载</a> ·
  <a href="docs/">文档</a> ·
  <a href="#自建服务器">自建</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-zh-Hans.svg" height="44" alt="在 App Store 下载"></a>&nbsp;&nbsp;<a href="https://openpeas.com/zh/download/"><img src=".github/assets/mac-download-zh-Hans.svg" height="44" alt="下载 OpenPeas Mac 版"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy 扫你的码，请你的分身给她的面包店做个订购页。分身照你的价目表报价 1,620 美元，她说成交。你在手机上点「去看」和「接受」，Mac 上的 Claude Code 就开工，手机上的进度跟着从 0/4 走到 2/4"></p>

**OpenPeas 是一个开源的 AI 分身，替你打工、替你赚钱。来找你的人先和分身聊：它问清对方要什么、照你的价目表报价、把活排好；你在手机上点一下「接受」，电脑上的 Claude Code 就开工。你还能在手机上带着电脑上的所有 Claude Code 窗口干活，派活、看进度、做决定；你和联系人之间也可以互相托付事情。** OpenPeas 是独立产品，不是 Anthropic 出品。

OpenPeas 由 iPhone App 和 Mac 客户端组成。Claude Code 在你的 Mac 上跑，用你自己的账号；Mac 客户端是手机和 Claude Code 窗口（也就是会话）之间的桥梁。资料一直留在你的电脑上，不用搬到另一台云电脑；手机和服务器只传加密过的消息。手机 App、Mac 客户端、Claude Code 插件和服务器全部开源，服务器也可以自己搭。

## 为什么用 OpenPeas

你的文件、你的软件、你的创意，还有没做完的工作，都在你自己的电脑上。OpenPeas 让你把工作直接交给这台电脑上的 AI：

- **替你接活。** 你的数字分身了解你的习惯、工作、业务和价格。别人通过一个链接随时都能找它：它介绍你、问清要什么，照你的价目表报价（报价单上写明以你确认为准）。发出去什么由你定。
- **电脑替你干活。** 接下一单，或者在手机上说一句要做什么，电脑上就开一个 Claude Code 窗口去做。一件事，或者十件事，都可以同时做。
- **需要你决定的时候，它会找到你。** 所有窗口的权限请求、提问和计划，排进手机上同一个列表，点一下就答，不用一个个窗口翻。
- **人和人之间托付事情。** 和联系人聊天、把一件事交给对方。两边的 AI 都参与：写清要什么、做完交回来，你逐条验收。

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="三个 Claude Code 窗口各自停下来问一件事，每一件都进了手机上的同一个列表"></p>

> [!TIP]
> **适合谁：** 接活的自由职业者、工作室和小生意，想让 AI 分身替你接客户、让电脑替你干活；也适合想把自己电脑上的 Claude Code 当成 AI 助理、离开电脑也要接着推进的人。
> **不适合谁：** 一次只开一个会话、只想偶尔看一眼，用 Anthropic 官方的 [Remote Control](https://code.claude.com/docs/en/remote-control) 就够了，不用再装一个 App。

## 在手机上能做什么

在手机上，你可以给 Claude Code 派活、回答每个窗口的权限请求、看每个任务做到哪、看今天该做什么，还能和联系人聊天、托付事情。这些在 Mac 客户端上也都能做，两边看到的总是一样：在一边答了，另一边马上跟着变。

### 在手机上给 Claude Code 派活

一句话说要做什么，再选个项目。OpenPeas 在你电脑上开一个 Claude Code 窗口去做，默认开一个独立分支。模式和 Claude Code 官方的一样：**Auto**、**Manual**、**Accept edits**、**Plan**、**Bypass permissions**，默认是你上次选的；开工以后随时能换。也可以给这个任务选模型和思考深度，页面上一直写着用的是哪个，先是你上次选的；开工以后在任务详情里还能换，只改这个任务。

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="在手机上给 Claude Code 派新任务：项目 tigers-carpool，模式 Auto，写好要做什么，点发送，Mac 上的任务就开始了"></p>

### 所有窗口的权限请求，在一个列表里批

所有窗口的权限请求、提问和计划审批，都排进同一个列表，叫 **需要你**。每一条都写清楚是哪个窗口、要做什么，命令写全。点 **允许** 或 **拒绝**，窗口就接着干；Mac 上的同一条也同时消失。有窗口等你时会推送到手机，推送里不带任何内容。

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="在手机上回答一个 Claude Code 窗口的问题（免费用户每分钟 60 次），卡片收起；再打开另一个窗口写的计划并批准"></p>

### 每个任务做到哪，一眼看到

每个任务都写着现在在做什么、做到哪一步、改了哪些文件。Claude 问要不要合并、发版时，在手机上就能答。长任务晚上挂着跑，早上躺在床上就能看结果。

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="手机上一个任务的步骤清单：一步打勾、下一步开始，2/5 变 3/5"></p>

### 看今天该做什么

首页最下面是今天的建议：根据你最近的工作，最多 10 条，最重要的 3 条排在前面。每条都写着为什么。你点 **开始做** 之前，什么都不会动。每条还有 **稍后**（放进 **稍后做**，一直留着，等你处理）和 **忽略**；Claude 帮不上的那条，**开始做** 换成 **做好了**。建议越用越准：你点了什么、可选的原因（比如 **说得不对**）、在 **告诉 Claude** 里写的一句话，下次出建议时都交给 Claude。Claude 还会总结几条 **你的习惯**，在设置里能看、能删。[它怎么照你的反馈学](https://openpeas.com/learn/make-claude-code-learn-from-feedback)（英文）。5 小时和 7 天两个额度还剩多少，一直摆在首页顶上。

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="手机首页最下面的今天的建议：在第一条（查结账为什么慢了 2.7 倍）上点开始，打开新任务、话已经写好，发送后开始跑"></p>

### 在灵动岛和锁屏上直接答

有事要你决定时，iPhone 的灵动岛（Dynamic Island）和锁屏上会出现 OpenPeas。长按就能点 **允许** 或 **拒绝**，不用打开 App。锁屏上只显示有几件事等你和 **打开**，不写是什么事。

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="不在 App 里时，灵动岛显示 3 件等你；长按展开，在 TestFlight 上传那件上点「允许」，变成 2 件，下一件是个问题"></p>

### 发截图，或者停下一个任务

照片、截图、视频或任何文件，都能发给窗口，最大 100 MB。窗口会被告知只能看，不能改，也不能删。点一下 **■ 停下**，电脑上的任务就停，后台命令也一起停。不想打字，也可以点一下话筒说，转成的文字放进输入框，看过再发。

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="在小组件那个任务里，从手机发一张截图：到了下午 6 点，主屏小组件还是昨晚的菜。截图送到 Mac，Claude 看了图，说出下午 4 点没刷新的原因"></p>

### 和同事聊天，托付一件事

用邮箱或扫对方的码加人。对方同意以后，就能聊天、发照片和文件、互相托付事情。一句话说你要什么：你自己电脑上的 AI 去看项目，不清楚的先问你，再写好一份交代，附上「做到什么算做完」的清单，你看过才发出去。对方点 **接受** 后，由对方 Mac 上的 Claude Code 去做；交回来的东西，你逐条验收。也可以把联系人加进一个任务，在手机上或 Claude Code 终端窗口里打 `@` 加名字，这句话就发给这个人，不发给 Claude。

联系人在手机和 Mac 上都有；写交代和干活在 Mac 上。

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="和 Jordan Reed 的对话里，你 Mac 上的 AI 写好了一份交代：购物清单里藏起储藏柜里已有的东西，附做完的标准。打开看过，发给 Jordan；Jordan 交回来以后逐条验收，每一条你的 AI 都先对过"></p>

### 让分身替你接待来找你的人

给别人一个链接：`openpeas.com/u/` 加上你挑的名字，对方在浏览器里就能找你，不用装 App。你的分身是你 Mac 上的 AI，照你告诉它的回答。它先拟好回复给你看，你点 **发送** 才发出去。来访的人会被告知这是 AI，而且你能看到全部对话。在 Mac 的 **设置** › **你的分身** 里设置。网页上的这些对话不走端到端加密，[具体是什么意思](#服务器看得到什么看不到什么)。

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="有人从你的网页链接找来，问网站能不能下周末上线。你的分身拟好了回复，你点「发送」才发出去"></p>

### 在 Mac 上：菜单栏里管所有 Claude Code 窗口

OpenPeas 待在 Mac 的菜单栏里。有事要你决定，图标上显示几件，点开就能答。主窗口能看每个任务改了哪些代码，也能管所有设置。人在电脑前，手机不响；你走开了，才提醒到手机。Mac 上的通知只写任务名，共享屏幕也不怕。

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="Mac 上弹出通知「Ship 2.4 to TestFlight needs you」，OpenPeas 菜单栏图标变成 3；点开菜单栏小窗，在上传那件上点「允许」，变成 2"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="Mac 上的 OpenPeas 主窗口：在左边的卡上点「允许」，右边那个任务的 Claude Code 终端接着跑"></p>

**对 Mac 很轻。** 开着 23 个 Claude Code 窗口、只挂在菜单栏时，OpenPeas 界面约占 0% 处理器、22 MB 内存，后台约占 2.6% 处理器、46 MB。两者之间只传变了的部分，看不见的窗口停止刷新，任务改了哪几行这类大块内容要打开才读。测试里定了速度和内存的上限，谁把 OpenPeas 改慢、改胖，测试就不过。

每个功能的详细介绍：[官网的功能页](https://openpeas.com/zh/features/)。

## OpenPeas 怎么工作

OpenPeas 通过一个端到端加密的中转，把你的手机连到电脑上的 Claude Code 窗口。Claude Code 还是在你自己的电脑上跑，用你自己的账号。OpenPeas 在它周围加了四块，每块只管一件事。

```mermaid
flowchart LR
    phone["Phone app<br/>iPhone · iPad"]
    relay["Relay<br/>MQTT over WebSocket<br/>ciphertext only"]
    core["OpenPeas for Mac<br/>Rust core<br/>book of record"]
    plugin["OpenPeas plugin<br/>loaded in every window"]
    cc["Claude Code windows<br/>desktop app or terminal"]

    phone <-->|end-to-end encrypted| relay
    relay <-->|outbound connection only| core
    core <-->|local socket| plugin
    plugin <--> cc
```

| 哪一块 | 管什么 | 绝不做什么 |
|---|---|---|
| **Claude Code 窗口** | 照常在你的电脑上干活。 | — |
| **插件** | 在每个 Claude Code 窗口里跑。报告窗口在做什么，把你的回答交回给它。 | 不拿钥匙，也不自己替你答。Mac 客户端不回话时，它就放手，让 Claude Code 在电脑上问你。 |
| **Mac 客户端** | 账本：所有窗口、任务、卡片和设置都记在这里。连中转，负责加密解密，开新的 Claude Code 窗口。Rust 写的核心在后台跑，Swift 写的界面画菜单栏小窗和主窗口。 | 不把任何能看懂的内容发给服务器。 |
| **中转** | 在手机和 Mac 之间、你和联系人之间传加密消息，管账号和推送。 | 不读这些消息。它没有钥匙。 |
| **手机 App** | 显示 Mac 客户端说的，把你的回答发回去。存着你和联系人的聊天。 | 不自己替你的窗口做任何决定。 |

**每件事只有一个说了算的。** Mac 客户端是账本，插件报告和执行，中转只转发，手机只显示和发送。手机和 Mac 同时答了同一张卡，先到账本的为准，另一边会显示是谁处理的。

**联系人是手机自己存的唯一一样东西。** 人和人之间的消息，给对方的每台设备各加密一份，在服务器的信箱里等着被取走。你的手机自己收发，存在加密的数据库里，Mac 开没开都行。写交代、验收交回来的东西、分身拟回复要用 Mac，因为 Claude 在那里跑。

**在手机上点「允许」以后，发生了什么：**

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

**代码从不离开你的电脑。** 手机和服务器只传消息。也正因为这样，Mac 得开着、醒着、联着网，手机才找得到它。有任务在跑时，OpenPeas 会让 Mac 别睡（合上盖子还是会睡）。

完整设计：[docs/architecture.md](docs/architecture.md)（英文）。消息格式和测试向量：[docs/protocol.md](docs/protocol.md)（英文）。写给所有人看的版本：[OpenPeas 怎么工作](https://openpeas.com/zh/open-source#how-it-works)。

## 安全和隐私

OpenPeas 端到端加密，从不碰你的 Claude 登录信息，没人答的事也从不当成你批准了。在手机上批准一条命令，就是在你电脑上运行它。所以 OpenPeas 守着三条规矩：只用文档写明的接口，要紧的事留给你定，谁也冒充不了你。

### 端到端加密

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="一条消息在手机上加密，经过 OpenPeas 服务器时是一串乱码，只有到了 Mac 上才解开"></p>

- **只用标准算法，不自己发明：** 密钥协商用 X25519，加上 HKDF-SHA256 和 AES-256-GCM。每台设备用 Ed25519 签名。
- **私钥从不离开设备。** 存在 iOS 钥匙串或 macOS 钥匙串里，从不经过服务器。
- **服务器换不掉加密。** 加密代码随 App 一起装好，从不从服务器下载。你的设备之间、你和联系人之间发的东西，服务器的代码里压根没有解开它们的代码。
- **不怕重放。** 每条命令带一个编号和时间，最多执行一次，过期的绝不执行。
- **联系人之间也一样。** 每台设备另有一套和人来往用的钥匙。你的账号给自己的设备清单签名，背着你加进来的设备，你的联系人那边不认。扫对方的码加人时，App 还会核对服务器没有换掉对方的钥匙。

源代码：[`crates/crypto`](crates/crypto)。手机端用 TypeScript 跑同一套方案，两边都用 [`docs/protocol/vectors/`](docs/protocol/vectors/) 里同一套测试向量核对。

### 配对和新手机

- **扫码就连。** Mac 上显示一个二维码，里面是它的公钥。用手机 App 一扫，这台 Mac 就进了你的账号。二维码每 5 分钟换一次。连上以后，Mac 上写明进了谁的账号；不对就点 **不是我，断开**。
- **密码被偷也没用。** 新手机登录你的账号后，要到 Mac 前点 **允许**，才能用这台 Mac。点之前两边先显示同一个 6 位数，你核对一下。这个开关叫 **新手机要我点允许**，默认开着。
- **在任何一台设备上，都能移除别的设备。** 被移除的手机马上断开。

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="一台新手机登录后，Mac 问你要不要允许，两边显示同一个 6 位数供你核对"></p>

> [!NOTE]
> **哪些地方你还得信任服务器。** 端到端加密保护的是消息内容。有两条配对的路，公钥还是从服务器拿的：一是你关掉了 **新手机要我点允许**；二是新 Mac 加进来时，你让账号里的其他手机保持勾选。手机自己扫过一台 Mac 的二维码，这台 Mac 的公钥就不再靠服务器。完全不想信任我们的服务器，就[自己搭一个](#自建服务器)。

### 服务器看得到什么、看不到什么

| 服务器存的 | 服务器看不到的 |
|---|---|
| 你的登录邮箱（加密存储）和登录方式 | 你的代码和改动 |
| 你账号里有哪些设备，以及它们的公钥 | 窗口要运行的命令 |
| 推送用的设备令牌 | 你和 Claude 的对话 |
| 还没送到的消息：加密的，送到就删，最多留 7 天 | 你发给窗口的照片和文件 |
| 你什么时候登录、加了设备、上了线 | 你的每日建议，以及你对建议的反馈 |
| 你的密码，只存 scrypt 哈希 | 你的 Claude 账号和登录信息 |
| 你的联系人是谁，你们什么时候来往、来往多少 | 你和联系人在 App 里写的、发的、托付的东西，以及你给对方看的名字和头像 |
| 如果你给分身挑了公开地址：这个名字、你公开的名字、头像和介绍 | 分身对你知道些什么、对来找你的人记得些什么。这些只留在你的 Mac 上 |
| 网页上和分身的对话及里面的文件，用服务器自己拿着的钥匙加密 | |

普通推送只写固定的字，比如「有 2 件事等你」「你有一条新消息」。不写项目名、命令和文件名，也不能在普通推送上直接批准。

> [!IMPORTANT]
> **第一处例外：灵动岛和锁屏。** App 没开着时，只能靠苹果的推送来更新它们。所以有几段短字会以明文经过苹果和我们的推送中继：任务名、电脑名、一句话说明要你决定什么，以及命令的前 60 个字左右。看起来带着密码、密钥或令牌的命令，一个字都不推。完整的命令、代码、计划、对话和文件，都不进推送。可以在 App 的 **我的** 里关掉；自建服务器的，可以替所有人关掉。

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="展开的灵动岛：左边是以明文经过苹果和推送中继的几段短字，右边是绝不进推送的内容"></p>

> [!IMPORTANT]
> **第二处例外：发语音。** 用说的写字时，录音要先转成文字，所以这一段不走端到端加密：录音经我们的服务器交给语音识别服务 Soniox。我们的服务器只在转的时候把录音放在内存里，不写进硬盘和日志；Soniox 转完马上删，不拿去训练。电脑上只收到文字，和打字一样加密。只打字就没有这一段。自建服务器可以换别家，或者不开语音。

> [!IMPORTANT]
> **第三处例外：在网页上和分身聊天。** 浏览器没法像 App 那样存钥匙，所以这些对话不走端到端加密。服务器加密存着，但钥匙在服务器手里，所以它读得到。这样两边在任何浏览器上都能重新打开这段对话。在那里交的文件也一样。你从不挑公开地址、也不去找别人的分身，就没有这一段；App 里联系人之间的聊天从来不在这里面。

### 只用 Claude Code 文档写明的接口

OpenPeas 只用 Anthropic 文档写明的方式接 Claude Code。你用的还是自己的账号和没改过的 Claude Code。

| OpenPeas 做什么 | 用的哪个文档写明的接口 |
|---|---|
| 看每个窗口在做什么，把你的回答交回去 | [插件](https://code.claude.com/docs/en/plugins)、[Mods](https://code.claude.com/docs/en/plugins/mods/overview) 和[钩子](https://code.claude.com/docs/en/hooks) |
| 列出正在跑的窗口 | `claude agents --json`（[Agent view](https://code.claude.com/docs/en/agent-view)） |
| 在手机上开新任务 | `claude --bg --name`（你写的第一行话就是这个会话的名字，桌面版里也一样） |
| 装 OpenPeas 之前你做过的任务，打开时看它们的对话；你的 Claude Code 能用哪些模型、自带的斜杠命令和帮手 | Mac 客户端里自带的 [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)（Apple 芯片）：`listSessions`、`getSessionMessages`（打开任务时才读，不存）、`supportedModels`、`supportedCommands`、`supportedAgents` |
| 每日建议 | 你离开 Mac 一会儿后，用 [`claude -p`](https://code.claude.com/docs/en/headless) 跑你自己的 Claude Code，用你自己的额度，默认开着（能关）。每次交给它你最近的工作、**你的习惯**和最近 30 天你对建议的处理，这些都只存在你的 Mac 上 |
| 写交代、验收交回来的东西、分身拟回复 | 同样是 `claude -p`，用你自己的额度，所有工具都关着：它只看得到交给它的那段文字 |

<sub>链接核对于 2026 年 11 月 10 日。</sub>

**OpenPeas 从不：**

- 读、存或转发你的 Claude 登录信息；
- 用没有文档的接口，或读 Claude Code 的内部文件；
- 替你在 Claude Code 界面上点来点去；
- 自己调用任何 AI 模型（只有把语音转成文字这一处例外，见上面）；
- 自己另做一个「跳过所有权限」的开关（Bypass permissions 是 Claude Code 官方的模式，要先在 Claude 里启用）。

**从不挡路。** 你自己在 Claude Code 里设的权限规则先生效，没人定的事才来问手机。OpenPeas 关了、坏了或断网了，Claude Code 照常在电脑上问你。没人答的事，不会当成你批准了。

### 权限模式

OpenPeas 的权限模式就是 Claude Code 官方的那几种，名字和意思都照官方：**Auto**（放不放行由 Claude Code 自己判断）、**Manual**（改东西之前都先问你）、**Accept edits**（改文件不问你，别的照样问）、**Plan**（先出计划，你同意了再动手）、**Bypass permissions**（什么都不问，要先在 Claude 里启用）。新任务默认用你上次选的；从没选过，就照这台电脑上最近一个窗口的模式，再没有就是 Auto。开工以后在手机和 Mac 上随时能换，换的就是电脑上那个窗口本身的模式。

OpenPeas 自己不拒绝任何命令，也不另加限制：放不放行由 Claude Code 和你自己设的权限规则决定，要问你的，就送到手机上问你。

报告漏洞：[SECURITY.md](SECURITY.md)（英文）。完整的安全模型：[docs/security-model.md](docs/security-model.md)（英文）。写给所有人看的版本：官网的[安全](https://openpeas.com/zh/security)和[隐私](https://openpeas.com/zh/privacy)。

## 和其他办法比

想在手机上带着 Mac 上的一堆 Claude Code 窗口干活，再加上替你接待别人的分身、和联系人互相托付事情，选 OpenPeas。只用一个会话，Anthropic 的 Remote Control 更简单。常见的几种办法，比较如下。

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **谁做的** | 独立产品，开源 | Anthropic | 独立产品，开源（MIT） | 你自己搭 |
| **要装什么** | 手机 App 和 Mac 客户端 | 不用另装：Claude App 或浏览器 | 手机 App 和 `happy` 命令行工具 | 手机上的 SSH App、tmux，再加一个能连回电脑的办法（比如 VPN） |
| **管哪些会话** | Mac 上的每个 Claude Code 窗口，桌面版和终端都算 | 你打开了它的会话（`/remote-control`，或在 `/config` 里对所有会话打开） | 在终端里用 `happy claude` 启动的会话 | 在 tmux 里跑的会话 |
| **同时管很多窗口** | 所有窗口共用一个 **需要你** 列表 | 服务器模式最多同时 32 个会话；不然要一个个会话打开 | 文档没写 | 一次一个终端 |
| **窗口等你时推送** | 有 | 有 | README 没写 | 没有 |
| **每日建议** | 有 | 没有 | 没有 | 没有 |
| **数字分身、联系人和托付** | 有 | 没有 | 没有 | 没有 |
| **数据走哪** | 端到端加密，经过我们的中转或你自己的 | 经 Anthropic API，走 TLS；连着时对话记录存在 Anthropic 的服务器上 | 端到端加密，经过 Happy 的中转 | 直接通过 SSH 连到你的电脑 |
| **自建服务器** | 能 | 不能 | 能（仓库里有中转服务器） | 不需要 |
| **其他编程 AI** | 不支持，只支持 Claude Code | 不支持 | 支持，包括 Codex | 终端里能跑的都行 |
| **电脑** | 第一版只有 Mac | Claude Code 能跑的地方都行 | `happy` 能跑的地方都行 | 能 SSH 进去的机器都行 |

**该用哪个？**

- **只用一个会话，偶尔看看：** 用 **Remote Control**。Anthropic 官方出的，不用另装，你手机上可能已经有 Claude App 了。
- **全在自己手里，不用任何第三方：** **SSH + tmux** 哪都能用，但你得在小屏幕上敲终端，也没有通知。
- **想把 Mac 上的 Claude Code 当成自己的 AI 助理，人不在也能推进，还要分身和联系人：** 这正是 **OpenPeas** 要做的。它跑在 Mac 上（Windows 客户端计划中），不支持 Linux，也只支持 Claude Code。

<sub>其他工具的情况来自它们自己的文档和 README，核对于 2026 年 11 月 10 日。如有过时，欢迎[提 issue](https://github.com/OpenPeas/openpeas/issues)。更详细的对比：[和 Remote Control](https://openpeas.com/zh/compare/couchship-vs-claude-code-remote-control)、[和 Happy](https://openpeas.com/zh/compare/couchship-vs-happy)、[和 SSH + tmux](https://openpeas.com/zh/compare/couchship-vs-ssh-tmux)。</sub>

## 快速上手

上手三步，约 5 分钟，不用改配置文件，也不用装开发工具。

1. **装手机 App，登录。** 在 [App Store](https://apps.apple.com/app/openpeas/id6842396885) 下载「OpenPeas」。用 Apple、Google 或邮箱登录。这是 OpenPeas 的账号，不是你的 Claude 账号。
2. **在 Mac 上装 OpenPeas。** [下载](https://openpeas.com/zh/download)后打开。它会列出要往 Claude Code 里加什么，点 **装上**。Mac 上不用登录。
3. **扫 Mac 上的码。** 在手机 App 里点 **扫码**，扫 Mac 上的二维码。完成。

手机还没装好？在 Mac 上点完 **装上** 后选 **先在电脑上用**，所有窗口、要你决定的事马上就在 Mac 上看得到。以后在主窗口、菜单栏小窗、「设置 › 手机和电脑」或 OpenPeas 菜单里点 **连手机** 随时连。

装 OpenPeas 之前就开着的 Claude Code 窗口，要重开一次才有全部功能。OpenPeas 会告诉你是哪几个。

| 你需要 | 版本 |
|---|---|
| iPhone 和 iPad | iOS 15.1 或以上。灵动岛和锁屏要 iOS 17.2 或以上。iPad 用同一个 App，界面跟着屏幕自适应。 |
| Mac | macOS 14 或以上，Apple 芯片和 Intel 都行 |
| Claude Code | 2.1.317 或以上，桌面版或终端都行，用你自己的账号登录 |

Mac 客户端不在 Mac App Store 上，因为商店里的应用不能启动 Claude Code。它经过苹果签名和公证，会自动更新。

一步步的教程：[在 Mac 上安装](https://openpeas.com/zh/guides/install-mac)、[配对手机](https://openpeas.com/zh/guides/pair-phone)、[第一个任务](https://openpeas.com/zh/guides/first-task)。

## 自建服务器

能。OpenPeas 的服务器可以自己搭，用的就是我们在跑的同一份代码，一个 `docker compose` 文件起来。账号和消息都留在你自己的机器上，手机和 Mac 连你的服务器，不连我们的。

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

**让设备连过去。**

- **Mac：** 在 OpenPeas 的设置里填上你服务器的地址。之后二维码里就带着这个地址。
- **手机：** 在登录页点 **用自己的服务器**，扫 Mac 上的码。一个字都不用敲。

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="在手机登录页点「用自己的服务器」，扫 Mac 上的码，自建服务器的地址自动带过来，不用打字"></p>

**推送还是经过我们的推送中继。** 苹果只收 App 发布者签名的推送，所以自建服务器没法直接发。推送中继免费，每台服务器每天最多 1 万条（不够可以找我们）。它只存推送要用的（设备编号、平台和推送令牌，含灵动岛令牌，加上防滥用的计数），从不存消息；每样存多久见[隐私政策](https://openpeas.com/zh/legal/privacy-policy)。上面说的锁屏上的字也经过它；在服务器配置里关掉，就只推件数。

**联系人不用另外配。** 服务器起来，聊天和托付就能用。网页上和分身聊天要先给服务器配三把它自己的钥匙才开，命令见[指南第 3.5 节](docs/self-hosting.md#35-contacts-and-clones)（英文）。

**管理后台。** 你的服务器自带一个网页后台：找、停用、注销账号，移除设备，改设备上限，下架分身做的网页或分身的公开地址，看注册数和在线的电脑数。管理员读不了消息，也不能冒充用户批准命令。管理员的每一步操作都有记录，改不了。

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="自建服务器的管理后台：一个账号的详情和设备，哪里都没有消息内容"></p>

服务器用 AGPL-3.0 许可证。完整指南、备份和升级：[docs/self-hosting.md](docs/self-hosting.md)（英文），以及[官网的自建教程](https://openpeas.com/zh/guides/self-host-server)。

## 目录和技术栈

OpenPeas 的每一部分都在这个仓库里：手机 App 用 React Native，Mac 客户端用 Swift，核心用 Rust，Claude Code 插件用 TypeScript，服务器用 Node。

| 路径 | 是什么 | 用什么写 |
|---|---|---|
| [`apps/mobile`](apps/mobile) | 手机 App，iPhone 和 iPad | TypeScript、React Native；灵动岛小组件用 Swift |
| [`apps/desktop/mac`](apps/desktop/mac) | Mac 客户端：菜单栏小窗、主窗口、配对、通知。核心说什么就画什么 | Swift、SwiftUI、AppKit |
| [`crates/core`](crates/core) | 电脑上的后台程序：存储、连中转和账号服务、插件和界面的本地连接、启动 Claude Code | Rust |
| [`crates/ledger`](crates/ledger) | 账本和它的规则：窗口、任务、卡片、版本。不碰任何 I/O | Rust |
| [`crates/crypto`](crates/crypto) | 端到端加密的信封、设备签名、配对核对 | Rust、RustCrypto |
| [`crates/protocol`](crates/protocol) | 各部分之间的所有消息 | Rust |
| [`plugin`](plugin) | Claude Code 插件，每个窗口都会加载 | TypeScript |
| [`packages/protocol`](packages/protocol) | 插件和手机 App 共用的 TypeScript 类型 | TypeScript |
| [`services/account`](services/account) | 账号、配对、中转凭证、加密的文件分片、推送、联系人之间的信箱、网页上和分身的对话 | TypeScript（Node）、PostgreSQL、Mosquitto |
| [`services/push-relay`](services/push-relay) | 推送中继，每台服务器都经它把推送交给苹果；存推送令牌，不存消息 | TypeScript（Node）、PostgreSQL |
| [`apps/admin`](apps/admin) | 管理后台网页，由账号服务在 `/admin` 下提供 | HTML、JavaScript |
| [`deploy`](deploy) | 自建用的 Docker Compose：HTTPS 代理、带备份的数据库、中转、监控 | Docker Compose |
| [`docs`](docs) | 架构、安全模型、协议、自建（英文） | Markdown |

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

下面这几条靠依赖关系卡死，不靠自觉：

- `protocol` 不依赖我们自己的任何其他部分；每一块都用它说话。
- `ledger` 是纯的：事件进去，状态出来。每条规则都能单独测，不用 Claude Code、手机或中转。
- 电脑上所有的 I/O 都在 `core` 里，所以 Mac 客户端的窗口全关了，它照样在跑。
- Mac 客户端不存状态，也不做决定：只画核心的状态，把点击交回去。
- `plugin` 不拿钥匙，也从不自己替你答；核心不回话时，Claude Code 照常问你。
- App 之间发的东西，服务器没有解开的代码：它是从结构上就解不开，不只是规定不许解。网页上和分身的对话是另一块，在 `services/account/src/web`，用的是服务器自己的钥匙。

## 从源码编译

OpenPeas 的每一部分都能在 Mac 上编译；iOS App 和 Mac 客户端只能在 macOS 上编译。

| 工具 | 版本 |
|---|---|
| Node | 26（见 `.node-version`） |
| pnpm | 12（`npm install -g pnpm@12`） |
| Rust | 版本写在 `rust-toolchain.toml` 里（先装 [rustup](https://rustup.rs)） |
| Xcode | 27，带 iOS 模拟器 |
| XcodeGen | 最新版（`brew install xcodegen`），生成 Mac 客户端的 Xcode 工程 |
| CocoaPods | 1.17，通过 Bundler 装 |
| PostgreSQL 和 Mosquitto | 16 和当前版本，跑服务器测试用 |
| Claude Code | 当前版本 |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **手机 App：** `cd apps/mobile && bundle install && cd ios && bundle exec pod install`，再从 Xcode 里运行。
- **Mac 客户端：** 在 `apps/desktop/mac` 里运行 `xcodegen`，再打开 `CouchShip.xcodeproj`；`sh apps/desktop/mac/scripts/test-all.sh` 跑 Mac 这边的全部测试。核心和插件只用 `cargo` 和 `node` 就能编译和测试，只有 Mac 客户端要 Xcode。
- **服务器：** `cd services/account && npm ci && sh scripts/selfcheck.sh`，跑全部服务器测试。

原生编译很吃资源，内存 16 GB 以上会好很多。真机、推送和 Apple 登录，要你自己的 Apple 开发者账号；其他的在模拟器里都能跑。


## 路线图

第一版支持 iPhone 和 Mac；接下来计划做 Windows 客户端。

**第一版有：** iPhone App（也能在 iPad 上用）、Mac 客户端、Claude Code 插件、中转和账号服务、联系人和托付、分身和网页聊天、带管理后台的自建服务器，以及六种语言（英文、简体中文、日文、韩文、法文、西班牙文）。

| 状态 | 内容 |
|---|---|
| 计划中 | Windows 客户端。Rust 核心写的时候就照着能在 Windows 上编译；Windows 客户端在 Mac 版之后做。 |
| 计划中 | 后续跟进，比如「稍后提醒我」、验收检查、每天收工时的小结 |
| 还没定 | Linux 客户端、鸿蒙、Apple Watch |
| 不打算做 | Claude Code 以外的编程 AI |

有想法欢迎到[讨论区](https://github.com/OpenPeas/openpeas/discussions/categories/ideas)说。

## 常见问题

<details>
<summary><strong>OpenPeas 要我的 Claude 登录信息或 API Key 吗？</strong></summary>

不要。OpenPeas 从不读、存或转发你的 Claude 登录信息和 API Key。Claude Code 还是在你电脑上用你自己的账号跑，OpenPeas 只通过 Anthropic 文档写明的接口（比如插件和钩子）接它。OpenPeas 的账号和你的 Claude 账号是分开的。[安全页有更多说明](https://openpeas.com/zh/security)。
</details>

<details>
<summary><strong>OpenPeas 会不会拖慢我的 Mac？</strong></summary>

不会。开着 23 个 Claude Code 窗口、只挂在菜单栏时，OpenPeas 界面约占 0% 处理器、22 MB 内存，后台约占 2.6% 处理器、46 MB；主窗口开着时界面约 78 MB。每个 Claude Code 窗口里，插件多占约 0.05% 到 0.1% 处理器。可以自己在「活动监视器」里搜 `couchship` 看。
</details>

<details>
<summary><strong>OpenPeas 的每日建议会越用越准吗？</strong></summary>

会。OpenPeas 的每日建议照你的处理来学。你的 Mac 记下最近 30 天你点了什么（**开始做**、**做好了**、**稍后**、**忽略**、**别再提**）、选的原因和在 **告诉 Claude** 里写的话，下次出建议时连同每种怎么用的规则一起交给 Claude：做好了的、放进稍后做的不再当新建议出，连着 3 天没点的往后排，点了 **说得不对** 的会让 Claude 回头查哪里判断错了。Claude 还会写最多 10 条 **你的习惯**，在设置里能删。**这份建议怎么来的** 里写着这次参考了你多少次反馈。[它怎么照你的反馈学](https://openpeas.com/learn/make-claude-code-learn-from-feedback)（英文）。
</details>

<details>
<summary><strong>OpenPeas 能看到我的代码吗？</strong></summary>

看不到。OpenPeas 在你的设备上就把代码、命令和对话加密了，OpenPeas 的服务器没有钥匙，打不开。例外有两处：iPhone 灵动岛和锁屏上的几行短字（任务名、要你决定什么、命令的开头），可以在 App 里关掉；用语音发话时，录音要经我们的服务器交给语音识别服务 Soniox 转成文字。网页上和分身的对话是另一回事：我们的服务器读得到。[服务器存了什么](#服务器看得到什么看不到什么)。
</details>

<details>
<summary><strong>OpenPeas 和官方的 Remote Control 有什么区别？</strong></summary>

Claude Code 的 Remote Control 让你在手机或浏览器上接着用一个 Claude Code 会话。OpenPeas 一次管一群窗口：要你决定的事都在一个列表里，每个任务做到哪都看得到，每天还建议你接下来做什么；另外还有替你接待别人的分身，和联系人之间互相托付事情。Remote Control 是 Anthropic 官方出的，不用另装 App。[完整对比](#和其他办法比)。
</details>

<details>
<summary><strong>在手机上操作 Claude Code，会多花额度吗？</strong></summary>

不会。在 OpenPeas 里看进度、点按钮，不花任何额度。从手机发给窗口的一句话，和在电脑上打字一样算。有几个功能会用一点你自己的额度：每日建议（默认开着，能关）、把窗口用纯文字提的问题变成能点的卡片，以及你用到时的托付和分身拟回复。OpenPeas 自己从不调用 AI 模型，只有发语音时会把录音转成文字。
</details>

<details>
<summary><strong>在手机上用 Claude Code，电脑要一直开着吗？</strong></summary>

要。Claude Code 在你的电脑上跑，电脑睡眠、合盖或关机，它就停了。电脑离线时，OpenPeas 会在手机上显示。这期间你发的回答，等电脑回来再送到，过期的绝不执行。有任务在跑时，只要不合盖，OpenPeas 会让 Mac 一直醒着。和联系人聊天不用电脑开着。
</details>

<details>
<summary><strong>OpenPeas 支持 Claude Code 桌面版吗，还是只支持命令行？</strong></summary>

都支持。OpenPeas 插件会加载进你 Mac 上的每个 Claude Code 窗口，不管它跑在 Claude 桌面版里还是终端里。需要 Claude Code 2.1.317 或以上。装 OpenPeas 之前就开着的窗口，要重开一次。
</details>

<details>
<summary><strong>手机丢了，别人能控制我的电脑吗？</strong></summary>

在另一台手机或 Mac 上，把丢的手机从 OpenPeas 账号里移除，它就再也连不到你的电脑。它的钥匙锁在手机的安全存储里，被移除的设备会马上断开。
</details>

<details>
<summary><strong>在手机上派的任务，权限怎么定？</strong></summary>

和 Claude Code 官方一样。OpenPeas 的模式就是官方的 Auto、Manual、Accept edits、Plan 和 Bypass permissions，默认用你上次选的，开工以后随时能换。OpenPeas 自己不拒绝任何命令，也不另加限制；要问你的，就送到手机上问你。[权限模式](#权限模式)。
</details>

<details>
<summary><strong>OpenPeas 开源吗？什么许可证？</strong></summary>

开源，OpenPeas 完全开源。手机 App、Mac 客户端、插件和服务器全在这个仓库里。服务器（包括推送中继）用 AGPL-3.0，App 和插件用 Apache-2.0。
</details>

<details>
<summary><strong>OpenPeas 要钱吗？</strong></summary>

免费，代码开源。
</details>

更多问题：[官网的常见问题](https://openpeas.com/zh/faq)。

## 参与贡献

欢迎报 bug、提想法。代码 PR 不收，原因和能帮上忙的事见 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。有问题到[讨论区](https://github.com/OpenPeas/openpeas/discussions)问。请遵守我们的[行为准则](CODE_OF_CONDUCT.md)（英文）。

## 许可证、致谢和声明

**许可证。** 服务器和推送中继：[AGPL-3.0](services/LICENSE)。手机 App、Mac 客户端和插件：[Apache-2.0](LICENSE)。

**致谢。** OpenPeas 建立在开源项目之上，包括 React Native、Tokio、Serde、RustCrypto 系列 crate、rusqlite 和 SQLite、rumqttc、rustls、Fastify、PostgreSQL、Eclipse Mosquitto、noble-curves 和 Sparkle。完整名单和各自的许可证见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

**声明。** OpenPeas 是独立产品，不是 Anthropic 出品，也没有得到 Anthropic 的认可或赞助。Claude 和 Claude Code 是 Anthropic 的商标。Apple 和 Apple 标志是 Apple Inc. 在美国和其他国家/地区注册的商标，App Store 是 Apple Inc. 的服务标记。

<sub>本 README 最后更新于 2026 年 12 月 17 日。</sub>
