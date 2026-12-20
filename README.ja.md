<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="OpenPeas のアプリアイコン：緑の四角の中に、豆がふたつ並んでいる"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>理想の AI アシスタントは、あなたのパソコンです。</strong></p>

<p align="center">パソコンを働かせよう。AI 分身が仕事を取ってきて、見積もりを出し、仕上げまでやります。報酬はあなたに。</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-Hans.md">简体中文</a> · <strong>日本語</strong> · <a href="README.ko.md">한국어</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

<p align="center">
  <a href="https://openpeas.com/ja/">公式サイト</a> ·
  <a href="#クイックスタート">ダウンロード</a> ·
  <a href="docs/">ドキュメント</a> ·
  <a href="#サーバーをセルフホストする">セルフホスト</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-ja.svg" height="44" alt="App Store からダウンロード"></a>&nbsp;&nbsp;<a href="https://openpeas.com/ja/download/"><img src=".github/assets/mac-download-ja.svg" height="44" alt="OpenPeas Mac 版をダウンロード"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy があなたのコードを読み取り、ベーカリーの注文ページを作れるか分身に尋ねます。分身は料金表から 1,620 ドルで見積もり、Wendy は「お願いします」と答えます。スマホで「見る」と「受ける」をタップすると Mac の Claude Code が作り始め、スマホの進み具合も 0/4 から 2/4 へ一緒に進みます"></p>

**OpenPeas は、あなたの代わりに働いて稼ぐ、オープンソースの AI 分身です。連絡してきた人とは、まず分身が話します。用件を聞き、あなたの料金表から見積もりを出し、仕事を段取りします。スマホで「受ける」をタップすれば、パソコンの Claude Code が作業を始めます。パソコンで動いているすべての Claude Code のウィンドウも、スマホから操作できます。作業を頼む、進み具合を見る、判断する。連絡先の人とは、仕事を任せ合えます。** OpenPeas は独立した製品で、Anthropic が作ったものではありません。

OpenPeas は、iPhone アプリと Mac アプリでできています。Claude Code はあなたの Mac で、あなた自身のアカウントのまま動きます。Mac アプリは、スマホと Claude Code のウィンドウ（セッション）をつなぐ橋渡し役です。データはずっとあなたのパソコンにあり、クラウド上の別のパソコンに移す必要はありません。スマホとサーバーがやり取りするのは、暗号化されたメッセージだけです。スマホアプリ、Mac アプリ、Claude Code プラグイン、サーバーはすべてオープンソースで、サーバーは自分で立てることもできます。

## OpenPeas を選ぶ理由

ファイルも、アプリも、アイデアも、やりかけの仕事も、もうあなたのパソコンの中にあります。OpenPeas を使えば、そのパソコンの AI に、そのまま仕事を任せられます。

- **仕事を取ってくる。** デジタル分身は、あなたの習慣や仕事、ビジネス、料金を知っています。リンクひとつで誰でもいつでも話しかけられ、分身は自己紹介をし、用件を聞き、料金表から見積もりを出します（見積もりには、あなたの確認をもって正式と書かれます）。何を送るかは、あなたが決めます。
- **仕事はパソコンがこなす。** 仕事を受けるか、スマホでひとこと頼めば、パソコンで Claude Code のウィンドウが開いて作業が始まります。ひとつでも、十でも、同時に進められます。
- **判断が必要なときは、向こうから知らせてくる。** すべてのウィンドウの権限確認、質問、プランが、スマホのひとつのリストに集まります。ウィンドウを一つひとつ見て回らなくても、タップひとつで答えられます。
- **人と人とで、仕事を任せ合う。** 連絡先の人とチャットして、仕事をひとつ任せられます。双方の AI が依頼内容を書き出し、できあがったものを返してくれます。それをあなたが項目ごとに確認します。

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="3 つの Claude Code のウィンドウがそれぞれ止まって確認を求め、どれもスマホのひとつのリストに入る"></p>

> [!TIP]
> **向いている人：** 仕事を受けるフリーランス、スタジオ、スモールビジネスで、AI 分身に客対応を任せ、パソコンに作業をさせたい人。そして、自分のパソコンの Claude Code を AI アシスタントとして使い、パソコンを離れても作業を進めたい人。
> **向いていない人：** セッションはひとつだけで、ときどき様子を見られれば十分という人。それなら Anthropic 公式の [Remote Control](https://code.claude.com/docs/en/remote-control) で足ります。別のアプリを入れる必要はありません。

## スマホでできること

スマホから Claude Code に作業を頼み、各ウィンドウの権限確認に答え、それぞれのタスクがどこまで進んだかを見て、今日やることを確かめられます。連絡先の人とチャットして、仕事を任せることもできます。同じことは Mac アプリでもでき、両方の表示はいつも同じです。どちらかで答えれば、もう一方にもすぐ反映されます。

### スマホから Claude Code に作業を頼む

やってほしいことをひとこと書いて、プロジェクトを選びます。OpenPeas がパソコンで Claude Code のウィンドウを開いて作業を始めます。標準では専用のブランチで動きます。モードは Claude Code 公式のものと同じで、**Auto**、**Manual**、**Accept edits**、**Plan**、**Bypass permissions** から選べます。最初は前回選んだモードになっていて、作業が始まってからも変えられます。タスクごとにモデルと思考の深さも選べます。どちらも最初は前回の設定で、選んだものは画面に常に表示されます。始まってからもタスクの詳細で変更でき、変更はそのタスクにだけ反映されます。

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="スマホから Claude Code に新しいタスクを頼む。プロジェクトは tigers-carpool、モードは Auto。やることを書いて送信をタップすると、Mac でタスクが始まる"></p>

### すべてのウィンドウの権限確認を、ひとつのリストで

すべてのウィンドウから届く権限確認、質問、プランの承認は、**あなたの判断待ち** というひとつのリストに並びます。どれも、どのウィンドウが何をしようとしているかが書かれていて、コマンドは全文が出ます。**許可** か **拒否** をタップすればウィンドウは作業を続け、Mac に出ていた同じカードも同時に消えます。判断を待っているウィンドウがあるとスマホに通知が届きますが、通知に中身は入りません。

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="スマホで Claude Code のウィンドウからの質問に「無料ユーザーは 1 分あたり 60 回」と答えると、カードが閉じる。続けて別のウィンドウが書いたプランを開いて承認する"></p>

### どのタスクがどこまで進んだか、ひと目でわかる

タスクごとに、いま何をしていて、どの段階まで来て、どのファイルを変えたかが出ます。マージやリリースをしてよいか Claude に聞かれても、スマホでそのまま答えられます。時間のかかるタスクは夜のうちに走らせておき、朝、ベッドの中で結果を見られます。

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="スマホで見るタスクの手順リスト。ひとつにチェックが付いて次が始まり、2/5 が 3/5 になる"></p>

### 今日やることを見る

ホームのいちばん下に、今日の提案が出ます。最近の作業をもとに最大 10 件、大事な 3 件が先頭です。どれにも理由が書いてあります。**始める** をタップするまで、何も動きません。各提案には **あとで**（**あとでやる** に移り、片づけるまで残ります）と **無視** もあります。Claude には手伝えない提案では、**始める** の代わりに **済んだ** が出ます。提案は使うほど的確になります。あなたが何をタップしたか、選んだ理由（**内容が違う** など）、**Claude に伝える** に書いたひとことが、次の提案づくりで Claude に渡されます。Claude は **あなたの習慣** もいくつかまとめ、設定で見たり消したりできます。[フィードバックからどう学ぶか](https://openpeas.com/learn/make-claude-code-learn-from-feedback)（英語）。5 時間と 7 日間、それぞれの上限まであとどれだけ使えるかは、ホームのいちばん上にいつも出ています。

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="スマホのホームのいちばん下にある今日の提案。先頭の「チェックアウトが 2.7 倍遅くなった原因を調べる」で始めるをタップすると、文面の入った新しいタスクが開き、送信すると動き出す"></p>

### Dynamic Island とロック画面から答える

判断が必要になると、iPhone の Dynamic Island とロック画面に OpenPeas が出ます。長押しすれば、アプリを開かずに **許可** か **拒否** をタップできます。ロック画面に出るのは待っている件数と **開く** だけで、何の件かは出ません。

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="アプリの外で、Dynamic Island に待ちが 3 件と出ている。長押しして開き、TestFlight へのアップロードの件で「許可」をタップすると 2 件になり、次は質問が出る"></p>

### スクリーンショットを送る、タスクを止める

写真、スクリーンショット、動画など、どんなファイルでも 100 MB までウィンドウに送れます。送ったファイルは参照用で、編集や削除はしないようウィンドウに指示します。**■ 停止** をタップすれば、パソコンのタスクが止まり、バックグラウンドのコマンドもいっしょに止まります。文字を打つ代わりに、マイクをタップして話すこともできます。話した内容は文字になって入力欄に入るので、確かめてから送れます。

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="ウィジェットのタスクに、スマホからスクリーンショットを 1 枚送る。午後 6 時なのに、ホーム画面のウィジェットは昨夜の献立のまま。スクリーンショットが Mac に届き、Claude が画像を見て、午後 4 時に更新されなかった原因を説明する"></p>

### 同僚とチャットして、仕事を任せる

メールアドレスを入力するか、相手の QR コードを読み取って、連絡先に追加します。相手が承認すれば、チャットをしたり、写真やファイルを送ったり、仕事を任せ合ったりできます。ほしいものをひとこと書くと、あなたのパソコンの AI がプロジェクトを調べ、わからないところはまずあなたに聞いてから、依頼書を書きます。依頼書には「どこまでできたら完了か」のチェックリストが付き、あなたが目を通してから送られます。相手が **受ける** をタップすると、相手の Mac の Claude Code が作業します。戻ってきたものは、あなたが項目ごとに確認します。連絡先の人をタスクに加えることもできます。スマホでも Claude Code のターミナルでも、`@` に続けて名前を打てば、そのメッセージは Claude ではなく、その人に届きます。

連絡先はスマホでも Mac でも使えます。依頼書の作成と実際の作業は、Mac で行います。

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="Jordan Reed とのチャットで、あなたの Mac の AI が依頼書を書き上げる。内容は「買い物リストで、パントリーにもうあるものを隠す」と、完了の条件。開いて確かめてから Jordan に送る。Jordan から戻ってきたら項目ごとに確認する。どの項目も、先にあなたの AI が照らし合わせてある"></p>

### 連絡してきた人への対応を、分身に任せる

`openpeas.com/u/` に、あなたが選んだ名前を付けたリンクを渡せば、相手はブラウザからあなたに連絡できます。アプリを入れる必要はありません。分身はあなたの Mac で動く AI で、あなたが教えたとおりに答えます。返事はまず下書きとしてあなたに見せ、あなたが **送信** をタップしたときにだけ送られます。連絡してきた人には、話し相手が AI であることを伝えます。会話はすべてあなたが確認できます。設定は Mac の **設定** › **あなたの分身** で行います。Web 上のこの会話はエンドツーエンド暗号化ではありません。[詳しくはこちら](#サーバーに見えるもの見えないもの)。

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="Web のリンクから来た人が、サイトを来週末に公開できるか聞いてくる。分身が返事を下書きし、あなたが「送信」をタップしたときにだけ送られる"></p>

### Mac では：すべての Claude Code のウィンドウを、メニューバーから

OpenPeas は Mac のメニューバーに常駐します。判断が必要なことがあるとアイコンに件数が出て、クリックすればその場で答えられます。メインウィンドウでは、タスクごとのコードの変更を見たり、すべての設定をしたりできます。パソコンの前にいるあいだスマホは鳴らず、席を離れてから知らせます。Mac の通知に出るのはタスク名だけなので、画面共有中でも安心です。

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="Mac に「Ship 2.4 to TestFlight needs you」という通知が出て、OpenPeas のメニューバーのアイコンが 3 になる。メニューバーの小さなウィンドウを開き、アップロードの件で「許可」をクリックすると 2 になる"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="Mac の OpenPeas メインウィンドウ。左のカードで「許可」をクリックすると、右に出ているそのタスクの Claude Code のターミナルが続きを実行する"></p>

**Mac に負担をかけません。** Claude Code のウィンドウを 23 個開き、メニューバーにアイコンだけを出した状態で、OpenPeas のアプリは CPU 約 0%・メモリ 22 MB、バックグラウンドの処理は CPU 約 2.6%・46 MB でした。両者のあいだでは変わった部分だけをやり取りし、見えていないウィンドウは更新を止め、タスクの変更行のような大きな内容は開いたときだけ読み込みます。テストで速度とメモリの上限を決めてあるので、OpenPeas を遅く、重くする変更はテストを通りません。

各機能の詳しい説明：[公式サイトの機能ページ](https://openpeas.com/features/)（英語）。

## OpenPeas の仕組み

OpenPeas は、エンドツーエンドで暗号化された中継を通して、スマホとパソコン上の Claude Code のウィンドウをつなぎます。Claude Code はこれまでどおり、あなたのパソコンで、あなた自身のアカウントのまま動きます。OpenPeas はその周りに 4 つの部品を足していて、部品ごとに受け持つことはひとつだけです。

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

| 部品 | 受け持つこと | 決してしないこと |
|---|---|---|
| **Claude Code のウィンドウ** | いつもどおり、あなたのパソコンで作業します。 | — |
| **プラグイン** | すべての Claude Code のウィンドウの中で動きます。ウィンドウが何をしているかを報告し、あなたの答えをウィンドウに渡します。 | 鍵を持つこと、勝手に答えること。Mac アプリから返事がなければ手を引き、Claude Code がパソコンであなたに確認します。 |
| **Mac アプリ** | 記録の正本です。すべてのウィンドウ、タスク、カード、設定をここに記録します。中継につなぎ、暗号化と復号を行い、新しい Claude Code のウィンドウを開きます。Rust で書いたコアがバックグラウンドで動き、Swift で書いたアプリがメニューバーの小さなウィンドウとメインウィンドウを表示します。 | 平文のままサーバーに送ること。 |
| **中継** | スマホと Mac のあいだ、あなたと連絡先の人とのあいだで、暗号化されたメッセージを運びます。アカウントとプッシュ通知も受け持ちます。 | メッセージを読むこと。鍵を持っていません。 |
| **スマホアプリ** | Mac アプリが伝えることを表示し、あなたの答えを送り返します。連絡先とのチャットを保存します。 | あなたのウィンドウについて、自分で何かを決めること。 |

**情報の正本は、ひとつだけ。** Mac アプリが記録の正本で、プラグインは報告と実行、中継は転送、スマホは表示と送信だけを受け持ちます。スマホと Mac が同じカードに同時に答えたときは、先に正本に届いたほうが採用され、もう一方にはどちらで処理したかが出ます。

**スマホが自分で保存するのは、連絡先だけ。** 人と人とのメッセージは、相手のデバイスごとに 1 通ずつ暗号化され、サーバーの受信箱に置かれ、相手のデバイスが取りに来るまで保管されます。スマホは自分で送受信し、暗号化されたデータベースに保存するので、Mac が起動していなくてもかまいません。依頼書を書く、戻ってきたものを確認する、分身が返事を下書きする、といった作業には Mac が必要です。Claude がそこで動いているからです。

**スマホで「許可」をタップしたときに起きること：**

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

**コードがパソコンの外に出ることはありません。** スマホとサーバーが運ぶのはメッセージだけです。そのため、スマホからの指示が Mac に届くには、Mac の電源が入っていて、スリープしておらず、ネットにつながっている必要があります。タスクの実行中は、OpenPeas が Mac をスリープさせません（ふたを閉じればスリープします）。

設計の全体：[docs/architecture.md](docs/architecture.md)（英語）。メッセージ形式とテストベクタ：[docs/protocol.md](docs/protocol.md)（英語）。開発者でない方向けの説明：[OpenPeas の仕組み](https://openpeas.com/ja/open-source#how-it-works)。

## セキュリティとプライバシー

OpenPeas はエンドツーエンドで暗号化され、Claude のログイン情報には一切触れず、誰も答えなかった確認を承認として扱うこともありません。スマホでコマンドを承認することは、あなたのパソコンでそのコマンドを実行することです。だから OpenPeas は 3 つのルールを守っています。公開されたインターフェースだけを使う、大事な判断はあなたに任せる、誰にもあなたのふりをさせない。

### エンドツーエンド暗号化

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="メッセージはスマホで暗号化され、読めない文字列のまま OpenPeas のサーバーを通り、Mac に届いて初めて開かれる"></p>

- **標準のアルゴリズムだけを使い、独自の方式は作りません。** 鍵交換は X25519、鍵導出は HKDF-SHA256、暗号化は AES-256-GCM。各デバイスは Ed25519 で署名します。
- **秘密鍵はデバイスから出ません。** iOS のキーチェーンか macOS のキーチェーンに保存され、サーバーを通ることはありません。
- **サーバーが暗号化を差し替えることはできません。** 暗号化のコードはアプリに組み込まれていて、サーバーからダウンロードすることはありません。あなたのデバイスどうし、あなたと連絡先の人とのあいだで送るものについては、それを開くコードがサーバー側にそもそもありません。
- **リプレイ攻撃を防ぎます。** すべてのコマンドに ID と時刻が付き、実行は 1 回まで。期限切れのコマンドは決して実行しません。
- **連絡先とのやり取りも同じです。** 各デバイスは、人とのやり取り用にもう 1 組の鍵を持っています。あなたのアカウントが自分のデバイス一覧に署名するので、あなたの知らないうちに追加されたデバイスは、連絡先の人の側で受け付けられません。相手のコードを読み取って連絡先に追加するときは、サーバーが相手の鍵をすり替えていないかもアプリが確かめます。

ソース：[`crates/crypto`](crates/crypto)。スマホでは同じ方式を TypeScript で実装していて、どちらも [`docs/protocol/vectors/`](docs/protocol/vectors/) の共通テストベクタで検証しています。

### ペアリングと新しいスマホ

- **コードを読み取れば、つながる。** Mac に、公開鍵の入った QR コードが出ます。スマホアプリで読み取れば、その Mac があなたのアカウントに加わります。コードは 5 分ごとに変わります。つながったあと、Mac にはどのアカウントに加わったかが出ます。違っていたら **自分ではない、接続を解除** をクリックしてください。
- **パスワードを盗まれても、それだけでは使えない。** 新しいスマホがあなたのアカウントにサインインしても、Mac の前で **許可** をクリックするまで、その Mac は使えません。クリックする前に、両方の画面に同じ 6 桁の数字が出るので照らし合わせてください。この設定（**新しいスマホは自分の許可が必要**）は、最初からオンになっています。
- **どのデバイスからでも、ほかのデバイスを外せます。** 外したスマホは、すぐに接続が切れます。

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="新しいスマホがサインインすると、Mac が許可するかどうかを聞いてくる。両方に同じ 6 桁の数字が出ていて、照らし合わせられる"></p>

> [!NOTE]
> **それでもサーバーを信頼する必要がある部分。** エンドツーエンド暗号化が守るのは、メッセージの中身です。ペアリングには、公開鍵をサーバーから受け取る経路が 2 つ残っています。ひとつは **新しいスマホは自分の許可が必要** をオフにしたとき。もうひとつは、新しい Mac を加えるときに、アカウント内のほかのスマホにチェックを入れたままにしたときです。スマホが自分で Mac の QR コードを読み取っていれば、その Mac の公開鍵についてはサーバーに頼りません。私たちのサーバーをまったく信頼したくなければ、[自分で立ててください](#サーバーをセルフホストする)。

### サーバーに見えるもの、見えないもの

| サーバーが保存するもの | サーバーに見えないもの |
|---|---|
| サインイン用のメールアドレス（暗号化して保存）とサインイン方法 | あなたのコードと変更内容 |
| アカウントにあるデバイスと、その公開鍵 | ウィンドウが実行しようとしているコマンド |
| プッシュ通知用のデバイストークン | Claude との会話 |
| まだ届いていないメッセージ：暗号化されたまま保存し、届いたら削除。最長 7 日 | ウィンドウに送った写真やファイル |
| いつサインインしたか、デバイスを追加したか、オンラインになったか | 毎日の提案と、それに対するあなたのフィードバック |
| パスワードは scrypt のハッシュだけ | Claude のアカウントとログイン情報 |
| 連絡先が誰か、いつ、どれくらいやり取りしたか | アプリで連絡先とやり取りした内容（書いたもの、送ったもの、任せたもの）。相手に見せている名前とアイコン |
| 分身に公開アドレスを選んだ場合：その名前、公開している名前、アイコン、自己紹介 | 分身があなたについて知っていること、連絡してきた人について覚えていること。どちらもあなたの Mac の中にだけあります |
| Web での分身との会話と、そこでやり取りしたファイル。サーバーが自分で持っている鍵で暗号化します | |

ふだんのプッシュ通知に出るのは、「確認待ちが 2 件あります」「新しいメッセージがあります」のような決まった文だけです。プロジェクト名、コマンド、ファイル名は入らず、ふだんの通知から直接承認することもできません。

> [!IMPORTANT]
> **例外その 1：Dynamic Island とロック画面。** アプリが開いていないとき、これらを更新できるのは Apple のプッシュ通知だけです。そのため、いくつかの短い文が、暗号化されないまま Apple と私たちのプッシュ中継を通ります。タスク名、パソコン名、何を判断してほしいかの 1 行、そしてコマンドの先頭 60 文字ほどです。パスワード、鍵、トークンを含んでいそうなコマンドは、1 文字も送りません。コマンドの全文、コード、プラン、会話、ファイルが通知に入ることはありません。アプリの **自分** タブでオフにできます。セルフホストのサーバーなら、全員分をまとめてオフにできます。

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="開いた Dynamic Island。左は、暗号化されずに Apple とプッシュ中継を通る短い文。右は、プッシュ通知には決して入らないもの"></p>

> [!IMPORTANT]
> **例外その 2：音声入力。** 話して入力するときは、録音を先に文字にする必要があるため、この部分はエンドツーエンド暗号化ではありません。録音は私たちのサーバーを通って、音声認識サービス Soniox に渡ります。私たちのサーバーは文字にしているあいだだけ録音をメモリに置き、ディスクにもログにも書きません。Soniox は文字にし終えたらすぐに削除し、学習には使いません。パソコンに届くのは文字だけで、打ち込んだときと同じように暗号化されます。文字を打つだけなら、この処理はありません。セルフホストのサーバーなら、別のサービスに替えることも、音声入力をオフにすることもできます。

> [!IMPORTANT]
> **例外その 3：Web での分身とのチャット。** ブラウザはアプリのように鍵を保管できないため、この会話はエンドツーエンド暗号化ではありません。サーバーは暗号化して保存しますが、鍵はサーバーが持っているので、中身を読めます。そのおかげで、どちらの側もどのブラウザからでも会話を開き直せます。そこでやり取りしたファイルも同じです。公開アドレスを選ばず、ほかの人の分身にも話しかけなければ、この処理はありません。アプリでの連絡先どうしのチャットが、ここに含まれることはありません。

### Claude Code のドキュメントにあるインターフェースだけを使う

OpenPeas は、Anthropic がドキュメントで公開している方法でだけ Claude Code につなぎます。自分のアカウントで、手を加えていない Claude Code をそのまま使えます。

| OpenPeas がすること | 使っている公開インターフェース |
|---|---|
| 各ウィンドウが何をしているかを知り、あなたの答えを返す | [プラグイン](https://code.claude.com/docs/en/plugins)、[Mods](https://code.claude.com/docs/en/plugins/mods/overview)、[フック](https://code.claude.com/docs/en/hooks) |
| 動いているウィンドウの一覧 | `claude agents --json`（[Agent view](https://code.claude.com/docs/en/agent-view)） |
| スマホから新しいタスクを始める | `claude --bg --name`（最初に書いた 1 行が、そのセッションの名前になります。デスクトップ版でも同じです） |
| OpenPeas を入れる前のタスクを開いて会話を見る。あなたの Claude Code で使えるモデル、組み込みのスラッシュコマンド、エージェントを調べる | Mac アプリに組み込んだ [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)（Apple シリコン）：`listSessions`、`getSessionMessages`（タスクを開いたときだけ読み、保存はしません）、`supportedModels`、`supportedCommands`、`supportedAgents` |
| 毎日の提案 | Mac から離れてしばらくすると、あなた自身の Claude Code を [`claude -p`](https://code.claude.com/docs/en/headless) で実行します。あなたの利用枠を使い、最初からオン（オフにもできます）。毎回、最近の作業、**あなたの習慣**、過去 30 日の提案への対応を渡します。どれもあなたの Mac の中にだけ保存されます |
| 依頼書を書く、戻ってきたものを確認する、分身が返事を下書きする | 同じく `claude -p` で、あなたの利用枠を使います。ツールはすべてオフで、渡された文章しか見えません |

<sub>リンクは 2026 年 11 月 10 日に確認しました（リンク先は英語）。</sub>

**OpenPeas が決してしないこと：**

- Claude のログイン情報を読む、保存する、転送する
- 非公開のインターフェースを使う、Claude Code の内部ファイルを読む
- あなたの代わりに Claude Code の画面をクリックして回る
- 自分で AI モデルを呼び出す（音声を文字にするときだけは例外です。上を参照）
- 「権限確認をすべてスキップ」する独自のスイッチを用意する（Bypass permissions は Claude Code 公式のモードで、先に Claude 側で有効にしておく必要があります）

**作業の邪魔はしません。** まず、あなたが Claude Code に設定した権限ルールが効きます。スマホに確認が来るのは、そのルールで決まらなかったときだけです。OpenPeas を終了している、動かなくなった、オフラインになった、といったときは、Claude Code がいつもどおりパソコンであなたに確認します。誰も答えなかったからといって、承認されたことにはなりません。

### 権限モード

OpenPeas の権限モードは、Claude Code 公式のものそのままで、名前も意味も公式どおりです。**Auto**（許可するかどうかを Claude Code 自身が判断）、**Manual**（何かを変える前に毎回確認）、**Accept edits**（ファイルの編集は確認なしで、それ以外は確認）、**Plan**（まずプランを出し、あなたが承認してから着手）、**Bypass permissions**（何も確認しない。先に Claude 側で有効にしておく必要があります）。新しいタスクは前回選んだモードで始まります。一度も選んだことがなければ、そのパソコンでいちばん最近使ったウィンドウのモードになり、それもなければ Auto です。作業が始まってからも、スマホと Mac のどちらからでも変えられます。変わるのは、パソコン上のそのウィンドウ自体のモードです。

OpenPeas が自分からコマンドを拒否したり、独自の制限を加えたりすることはありません。許可するかどうかは、Claude Code と、あなたが設定した権限ルールで決まります。あなたに確認が必要なものは、スマホに届きます。

脆弱性の報告：[SECURITY.md](SECURITY.md)（英語）。セキュリティモデルの全体：[docs/security-model.md](docs/security-model.md)（英語）。開発者でない方向けの説明：公式サイトの[セキュリティ](https://openpeas.com/ja/security)と[プライバシー](https://openpeas.com/ja/privacy)。

## ほかの方法との比較

Mac でたくさんの Claude Code のウィンドウを動かしていて、スマホから作業を進めたい、さらに連絡してきた人に対応してくれる分身や、連絡先の人と仕事を任せ合う仕組みもほしい。それなら OpenPeas です。セッションがひとつだけなら、Anthropic の Remote Control のほうが手軽です。よくある方法を比べると、次のとおりです。

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **作っているのは** | 独立した製品、オープンソース | Anthropic | 独立した製品、オープンソース（MIT） | 自分で組み合わせる |
| **入れるもの** | スマホアプリと Mac アプリ | 追加なし：Claude アプリかブラウザ | スマホアプリと `happy` コマンドラインツール | スマホの SSH アプリ、tmux、パソコンにつなぐ手段（VPN など） |
| **対象のセッション** | Mac 上のすべての Claude Code のウィンドウ（デスクトップ版でもターミナルでも） | オンにしたセッション（`/remote-control`、または `/config` で全セッション） | ターミナルで `happy claude` から始めたセッション | tmux の中で動いているセッション |
| **たくさんのウィンドウを同時に** | すべてのウィンドウの判断待ちを、ひとつの **あなたの判断待ち** リストにまとめる | サーバーモードで同時に最大 32 セッション。それ以外はセッションごとにオンにする | ドキュメントに記載なし | 一度にひとつのターミナル |
| **判断待ちのときのプッシュ通知** | あり | あり | README に記載なし | なし |
| **毎日の提案** | あり | なし | なし | なし |
| **デジタル分身、連絡先、仕事の依頼** | あり | なし | なし | なし |
| **データの通り道** | エンドツーエンド暗号化。私たちの中継か、自分の中継を通る | TLS で Anthropic API を通る。接続中は会話の記録が Anthropic のサーバーに保存される | エンドツーエンド暗号化。Happy の中継を通る | SSH でパソコンに直接 |
| **サーバーのセルフホスト** | できる | できない | できる（中継サーバーがリポジトリにある） | 不要 |
| **ほかのコーディングエージェント** | 非対応。Claude Code だけ | 非対応 | 対応。Codex など | ターミナルで動くものなら何でも |
| **パソコン** | 現在のバージョンは Mac のみ | Claude Code が動くところならどこでも | `happy` が動くところならどこでも | SSH で入れるマシンならどれでも |

**どれを選べばいい？**

- **セッションはひとつで、ときどき見るだけ：** **Remote Control** を。Anthropic 公式で、追加のインストールはいらず、すでにスマホに入っているかもしれない Claude アプリで使えます。
- **すべて自分の手元で、サードパーティは使いたくない：** **SSH + tmux** はどこでも使えます。ただし小さな画面でターミナルを操作することになり、通知もありません。
- **Mac の Claude Code を自分の AI アシスタントにして、席を外しても進めたい。分身や連絡先も使いたい：** それなら **OpenPeas** がぴったりです。動くのは Mac（Windows 版は計画中）で、Linux には対応しておらず、使えるのは Claude Code だけです。

<sub>ほかのツールの情報は、それぞれのドキュメントと README を 2026 年 11 月 10 日に確認したものです。古くなっていたら [issue でお知らせください](https://github.com/OpenPeas/openpeas/issues)。詳しい比較（英語）：[Remote Control との比較](https://openpeas.com/compare/couchship-vs-claude-code-remote-control)、[Happy との比較](https://openpeas.com/compare/couchship-vs-happy)、[SSH + tmux との比較](https://openpeas.com/compare/couchship-vs-ssh-tmux)。</sub>

## クイックスタート

3 ステップ、5 分ほどで始められます。設定ファイルの編集も、開発ツールのインストールもいりません。

1. **スマホアプリを入れて、サインインする。** [App Store](https://apps.apple.com/app/openpeas/id6842396885) から「OpenPeas」を入れます。Apple、Google、メールアドレスのどれかでサインインします。これは OpenPeas のアカウントで、Claude のアカウントではありません。
2. **Mac に OpenPeas を入れる。** [ダウンロード](https://openpeas.com/ja/download)して開きます。Claude Code に何を追加するかが表示されるので、**追加** をクリックします。Mac でのサインインはいりません。
3. **Mac に出たコードを読み取る。** スマホアプリで **読み取る** をタップし、Mac の QR コードを読み取ります。これで完了です。

スマホの準備ができていなくても大丈夫です。Mac で **追加** をクリックしたあと、**まずこの Mac で使う** を選んでください。すべてのウィンドウと判断待ちが、すぐに Mac で見られます。スマホはあとから、メインウィンドウ、メニューバーの小さなウィンドウ、**設定** › **スマホとコンピュータ**、または OpenPeas メニューの **スマホをつなぐ** から、いつでもつなげます。

OpenPeas を入れる前から開いていた Claude Code のウィンドウで、すべての機能を使うには、一度開き直す必要があります。該当するウィンドウは OpenPeas が表示します。

| 必要なもの | バージョン |
|---|---|
| iPhone と iPad | iOS 15.1 以降。Dynamic Island とロック画面には iOS 17.2 以降が必要です。iPad では同じアプリが、画面に合わせてレイアウトを変えます。 |
| Mac | macOS 14 以降。Apple シリコンと Intel のどちらにも対応 |
| Claude Code | 2.1.317 以降。デスクトップ版でもターミナルでもよく、自分のアカウントでサインインしておきます |

Mac アプリは Mac App Store では配布していません。App Store のアプリからは Claude Code を起動できないためです。Apple の署名と公証を受けていて、自動でアップデートされます。

手順ごとのガイド（英語）：[Mac へのインストール](https://openpeas.com/guides/install-mac)、[スマホのペアリング](https://openpeas.com/guides/pair-phone)、[最初のタスク](https://openpeas.com/guides/first-task)。

## サーバーをセルフホストする

OpenPeas のサーバーは、私たちが運用しているのと同じコードで、自分で立てられます。`docker compose` のファイルひとつで起動します。アカウントとメッセージは自分のマシンに置かれ、スマホと Mac は私たちのサーバーではなく、あなたのサーバーにつながります。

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

**デバイスを自分のサーバーにつなぐ。**

- **Mac：** OpenPeas の設定に、サーバーのアドレスを入力します。以後、QR コードにそのアドレスが入ります。
- **スマホ：** サインイン画面で **自分のサーバーを使う** をタップし、Mac の QR コードを読み取ります。何も入力する必要はありません。

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="スマホのサインイン画面で「自分のサーバーを使う」をタップし、Mac のコードを読み取ると、セルフホストのサーバーのアドレスが入力なしで設定される"></p>

**プッシュ通知は、この場合も私たちのプッシュ中継を通ります。** Apple はアプリの配信元が署名したプッシュ通知しか受け付けないため、セルフホストのサーバーからは直接送れません。プッシュ中継は無料で、1 サーバーあたり 1 日 10,000 件まで使えます（足りなければご相談ください）。保存するのはプッシュ通知に必要なもの（デバイス ID、プラットフォーム、Live Activity 用を含むプッシュトークン、乱用を防ぐためのカウント）だけで、メッセージは保存しません。項目ごとの保存期間は[プライバシーポリシー](https://openpeas.com/ja/legal/privacy-policy)にあります。前述のロック画面の文もここを通ります。サーバーの設定でオフにすれば、件数だけを送るようになります。

**連絡先は、追加の設定なしで使えます。** サーバーが起動すれば、チャットも仕事の依頼もそのまま使えます。Web での分身とのチャットを使うには、先にサーバー自身の鍵を 3 つ設定する必要があります。コマンドは[ガイドの 3.5 節](docs/self-hosting.md#35-contacts-and-clones)（英語）にあります。

**管理コンソール。** サーバーには Web の管理コンソールが付いています。アカウントの検索・停止・削除、デバイスの取り外し、デバイス数の上限の変更、分身が作ったページや分身の公開アドレスの取り下げができ、登録数やオンラインのパソコンの台数も見られます。管理者はメッセージを読めず、ユーザーになりすましてコマンドを承認することもできません。管理者の操作はすべて記録され、その記録は変更できません。

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="セルフホストのサーバーの管理コンソール。アカウントの詳細とデバイスが出ていて、メッセージの中身はどこにも出ない"></p>

サーバーのライセンスは AGPL-3.0 です。ガイドの全体、バックアップとアップグレード：[docs/self-hosting.md](docs/self-hosting.md)（英語）と[公式サイトのセルフホストのガイド](https://openpeas.com/guides/self-host-server)（英語）。

## リポジトリ構成と技術スタック

このリポジトリには OpenPeas のすべての部品が入っています。スマホアプリは React Native、Mac アプリは Swift、コアは Rust、Claude Code プラグインは TypeScript、サーバーは Node で書いています。

| パス | 中身 | 使っている技術 |
|---|---|---|
| [`apps/mobile`](apps/mobile) | スマホアプリ（iPhone と iPad） | TypeScript、React Native。Dynamic Island のウィジェットは Swift |
| [`apps/desktop/mac`](apps/desktop/mac) | Mac アプリ：メニューバーの小さなウィンドウ、メインウィンドウ、ペアリング、通知。コアの状態を表示するだけ | Swift、SwiftUI、AppKit |
| [`crates/core`](crates/core) | パソコンで動くバックグラウンドの本体：保存、中継とアカウントサービスへの接続、プラグインとアプリとのローカル接続、Claude Code の起動 | Rust |
| [`crates/ledger`](crates/ledger) | 記録の正本とそのルール：ウィンドウ、タスク、カード、バージョン。I/O には触れない | Rust |
| [`crates/crypto`](crates/crypto) | エンドツーエンド暗号化のメッセージ形式（エンベロープ）、デバイスの署名、ペアリングの照合 | Rust、RustCrypto |
| [`crates/protocol`](crates/protocol) | 部品間でやり取りするすべてのメッセージ | Rust |
| [`plugin`](plugin) | Claude Code プラグイン。すべてのウィンドウに読み込まれる | TypeScript |
| [`packages/protocol`](packages/protocol) | プラグインとスマホアプリで共有する TypeScript の型 | TypeScript |
| [`services/account`](services/account) | アカウント、ペアリング、中継の認証情報、暗号化されたファイルの断片、プッシュ通知、連絡先どうしの受信箱、Web での分身とのチャット | TypeScript（Node）、PostgreSQL、Mosquitto |
| [`services/push-relay`](services/push-relay) | すべてのサーバーが Apple に通知を届けるときに通るプッシュ中継。プッシュトークンは保存し、メッセージは保存しない | TypeScript（Node）、PostgreSQL |
| [`apps/admin`](apps/admin) | 管理コンソールの Web ページ。アカウントサービスが `/admin` で配信 | HTML、JavaScript |
| [`deploy`](deploy) | セルフホスト用の Docker Compose：HTTPS プロキシ、バックアップ付きのデータベース、中継、監視 | Docker Compose |
| [`docs`](docs) | アーキテクチャ、セキュリティモデル、プロトコル、セルフホスト（英語） | Markdown |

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

次のルールは、心がけではなく、依存関係そのもので守らせています。

- `protocol` は、私たちが書いたほかのどの部品にも依存しません。すべての部品が、これを使って通信します。
- `ledger` は副作用を持ちません。イベントが入り、状態が出るだけ。どのルールも、Claude Code、スマホ、中継なしで単独でテストできます。
- パソコン上の I/O はすべて `core` にあります。だから Mac アプリのウィンドウをすべて閉じても、`core` は動き続けます。
- Mac アプリは状態を持たず、何も決めません。コアの状態を表示し、クリックをコアに返すだけです。
- `plugin` は鍵を持たず、自分で答えることもありません。コアから返事がなければ、Claude Code がいつもどおり確認します。
- アプリどうしで送るものについては、サーバーにそれを開くコードがありません。方針として開かないのではなく、構造上開けないのです。Web での分身とのチャットは別扱いで、`services/account/src/web` にあり、サーバー自身の鍵を使います。

## ソースからビルドする

OpenPeas のすべての部品は Mac でビルドできます（iOS アプリと Mac アプリのビルドには macOS が必要です）。

| ツール | バージョン |
|---|---|
| Node | 26（`.node-version` を参照） |
| pnpm | 12（`npm install -g pnpm@12`） |
| Rust | `rust-toolchain.toml` で固定（先に [rustup](https://rustup.rs) を入れる） |
| Xcode | 27、iOS シミュレータ付き |
| XcodeGen | 最新版（`brew install xcodegen`）。Mac アプリの Xcode プロジェクトを生成します |
| CocoaPods | 1.17、Bundler 経由で入れる |
| PostgreSQL と Mosquitto | 16 と最新版。サーバーのテストに使います |
| Claude Code | 最新版 |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **スマホアプリ：** `cd apps/mobile && bundle install && cd ios && bundle exec pod install` を実行してから、Xcode で実行します。
- **Mac アプリ：** `apps/desktop/mac` で `xcodegen` を実行してから、`CouchShip.xcodeproj` を開きます。Mac 側のテストは `sh apps/desktop/mac/scripts/test-all.sh` でまとめて実行できます。コアとプラグインは `cargo` と `node` だけでビルドとテストができ、Xcode が必要なのは Mac アプリだけです。
- **サーバー：** `cd services/account && npm ci && sh scripts/selfcheck.sh` で、サーバーのテストをすべて実行します。

ネイティブのビルドは重いので、メモリは 16 GB 以上あると快適です。実機での実行、プッシュ通知、Apple でのサインインには、自分の Apple Developer アカウントが必要です。それ以外は、すべてシミュレータで動きます。


## ロードマップ

現在のバージョンは iPhone と Mac に対応しています。次は Windows 版を計画しています。

**現在のバージョンに入っているもの：** iPhone アプリ（iPad でも使えます）、Mac アプリ、Claude Code プラグイン、中継とアカウントのサービス、連絡先と仕事の依頼、分身と Web チャット、管理コンソール付きのセルフホスト、6 つの言語（英語、簡体字中国語、日本語、韓国語、フランス語、スペイン語）。

| 状態 | 内容 |
|---|---|
| 計画中 | Windows 版。Rust のコアは、はじめから Windows でもビルドできるように書いています。Windows 版は Mac 版のあとに作ります。 |
| 計画中 | 「あとで知らせる」、完了チェック、1 日の終わりのまとめなどのフォローアップ |
| 未定 | Linux 版、HarmonyOS、Apple Watch |
| 予定なし | Claude Code 以外のコーディングエージェント |

アイデアは [Discussions](https://github.com/OpenPeas/openpeas/discussions/categories/ideas) にどうぞ。

## よくある質問

<details>
<summary><strong>OpenPeas に、Claude のログイン情報や API キーは必要ですか？</strong></summary>

いいえ。OpenPeas が Claude のログイン情報や API キーを読んだり、保存したり、転送したりすることはありません。Claude Code はこれまでどおりあなたのパソコンで、あなた自身のアカウントのまま動きます。OpenPeas は、プラグインやフックなど、Anthropic がドキュメントで公開しているインターフェースだけでつなぎます。OpenPeas のアカウントは、Claude のアカウントとは別のものです。[詳しくはセキュリティのページへ](https://openpeas.com/ja/security)。
</details>

<details>
<summary><strong>OpenPeas を入れると、Mac は遅くなりますか？</strong></summary>

なりません。Claude Code のウィンドウを 23 個開き、メニューバーにアイコンだけを出した状態で、OpenPeas のアプリは CPU 約 0%・メモリ 22 MB、バックグラウンドの処理は CPU 約 2.6%・46 MB でした。メインウィンドウを開いているときは、アプリが約 78 MB になります。Claude Code の各ウィンドウでは、プラグインの分として CPU が約 0.05〜0.1% 増えます。アクティビティモニタで `couchship` を検索すれば、ご自身で確かめられます。
</details>

<details>
<summary><strong>OpenPeas の毎日の提案は、使うほど的確になりますか？</strong></summary>

なります。OpenPeas の毎日の提案は、あなたの対応から学びます。Mac は過去 30 日分について、あなたがタップしたもの（**始める**、**済んだ**、**あとで**、**無視**、**もう不要**）、選んだ理由、**Claude に伝える** に書いたひとことを記録し、それぞれをどう扱うかのルールといっしょに、次の提案づくりで Claude に渡します。済んだものや「あとでやる」に移したものは新しい提案として出さず、3 日続けて触れなかった提案は後ろに回し、**内容が違う** を選ぶと、Claude がどこで判断を誤ったかを見直します。Claude は **あなたの習慣** も最大 10 件書き、設定で消せます。**この提案のでき方** には、その回に参考にしたフィードバックの数が出ます。[フィードバックからどう学ぶか](https://openpeas.com/learn/make-claude-code-learn-from-feedback)（英語）。
</details>

<details>
<summary><strong>OpenPeas に、私のコードは見えますか？</strong></summary>

見えません。OpenPeas はコード、コマンド、会話をあなたのデバイスで暗号化し、OpenPeas のサーバーにはそれを開く鍵がありません。例外は 2 つです。ひとつは iPhone の Dynamic Island とロック画面に出る短い文（タスク名、何を判断してほしいか、コマンドの先頭）で、これはアプリでオフにできます。もうひとつは音声入力で、録音が私たちのサーバーを通って音声認識サービス Soniox に渡り、文字になります。Web での分身との会話は別で、私たちのサーバーでは中身を読めます。[サーバーが保存しているもの](#サーバーに見えるもの見えないもの)。
</details>

<details>
<summary><strong>OpenPeas と、公式の Remote Control はどう違いますか？</strong></summary>

Claude Code の Remote Control は、ひとつの Claude Code セッションをスマホやブラウザで続けるための機能です。OpenPeas は、たくさんのウィンドウをまとめて扱います。判断が必要なものはひとつのリストに集まり、各タスクがどこまで進んだかが見え、次にやることを毎日提案します。さらに、連絡してきた人に対応してくれる分身と、連絡先の人と仕事を任せ合う仕組みもあります。Remote Control は Anthropic 公式の機能で、別のアプリを入れる必要はありません。[比較の全体](#ほかの方法との比較)。
</details>

<details>
<summary><strong>スマホから Claude Code を使うと、利用枠を余分に使いますか？</strong></summary>

いいえ。OpenPeas で進み具合を見たり、ボタンをタップしたりしても、利用枠は使いません。スマホからウィンドウに送るメッセージは、パソコンで打ち込むのと同じだけ使います。あなた自身の利用枠を少し使う機能もあります。毎日の提案（最初からオン、オフにもできます）、ウィンドウが文章で聞いてきた質問をタップで答えられるカードにする処理、それに、使ったときだけですが、仕事の依頼と分身の返事の下書きです。OpenPeas 自体が AI モデルを呼び出すことはなく、例外は音声を文字にするときだけです。
</details>

<details>
<summary><strong>スマホから Claude Code を使うあいだ、パソコンは起動したままにしておく必要がありますか？</strong></summary>

はい。Claude Code はあなたのパソコンで動くので、スリープしたり、ふたを閉じたり、電源を切ったりすると止まります。パソコンがオフラインのときは、OpenPeas がスマホにそう表示します。そのあいだに送った答えはパソコンがオンラインに戻ったときに届き、期限切れのものは決して実行されません。タスクの実行中は、ふたを閉じない限り、OpenPeas が Mac をスリープさせません。連絡先とのチャットには、パソコンを起動しておく必要はありません。
</details>

<details>
<summary><strong>OpenPeas は Claude Code のデスクトップ版に対応していますか？ CLI だけですか？</strong></summary>

どちらにも対応しています。OpenPeas のプラグインは、Claude のデスクトップアプリで動いていても、ターミナルで動いていても、Mac 上のすべての Claude Code のウィンドウに読み込まれます。Claude Code 2.1.317 以降が必要です。OpenPeas を入れる前から開いていたウィンドウは、一度開き直してください。
</details>

<details>
<summary><strong>スマホをなくしたら、ほかの人に私のパソコンを操作されますか？</strong></summary>

別のスマホか Mac で、なくしたスマホを OpenPeas のアカウントから外してください。そのスマホは二度とあなたのパソコンにつながりません。鍵はスマホの安全な保管領域に閉じ込められていて、外したデバイスはすぐに接続が切れます。
</details>

<details>
<summary><strong>スマホから頼んだタスクの権限は、どう決まりますか？</strong></summary>

Claude Code 公式と同じです。OpenPeas のモードは公式の Auto、Manual、Accept edits、Plan、Bypass permissions そのままで、前回選んだモードで始まり、作業が始まってからもいつでも変えられます。OpenPeas が自分からコマンドを拒否したり、独自の制限を加えたりすることはありません。あなたの確認が必要なものは、スマホに届きます。[権限モード](#権限モード)。
</details>

<details>
<summary><strong>OpenPeas はオープンソースですか？ ライセンスは？</strong></summary>

はい。OpenPeas は完全なオープンソースです。スマホアプリ、Mac アプリ、プラグイン、サーバーは、すべてこのリポジトリにあります。サーバー（プッシュ中継を含む）は AGPL-3.0、アプリとプラグインは Apache-2.0 です。
</details>

<details>
<summary><strong>OpenPeas は有料ですか？</strong></summary>

無料です。コードもオープンソースです。
</details>

ほかの質問：[公式サイトのよくある質問](https://openpeas.com/ja/faq)。

## コントリビュート

バグ報告とアイデアを歓迎します。コードのプルリクエストは受け付けていません。その理由と、代わりにお願いしたいことは [CONTRIBUTING.md](CONTRIBUTING.md)（英語）にあります。質問は [Discussions](https://github.com/OpenPeas/openpeas/discussions) へどうぞ。参加にあたっては[行動規範](CODE_OF_CONDUCT.md)（英語）を守ってください。

## ライセンス、謝辞、免責事項

**ライセンス。** サーバーとプッシュ中継：[AGPL-3.0](services/LICENSE)。スマホアプリ、Mac アプリ、プラグイン：[Apache-2.0](LICENSE)。

**謝辞。** OpenPeas は多くのオープンソースプロジェクトの上に成り立っています。React Native、Tokio、Serde、RustCrypto の各クレート、rusqlite と SQLite、rumqttc、rustls、Fastify、PostgreSQL、Eclipse Mosquitto、noble-curves、Sparkle などです。完全な一覧と各ライセンスは [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) にあります。

**免責事項。** OpenPeas は独立した製品です。Anthropic が作ったものではなく、Anthropic の承認や後援も受けていません。Claude と Claude Code は Anthropic の商標です。Apple と Apple のロゴは、米国およびその他の国で登録された Apple Inc. の商標です。App Store は Apple Inc. のサービスマークです。

<sub>この README の最終更新日：2026 年 12 月 17 日。</sub>
