<p align="center"><img src=".github/assets/openpeas-icon.png" width="112" alt="OpenPeas 앱 아이콘: 초록색 사각형 안에 콩 두 알이 나란히 있어요"></p>

<h1 align="center">OpenPeas</h1>

<p align="center"><strong>바라던 AI 비서, 바로 내 컴퓨터예요.</strong></p>

<p align="center">컴퓨터에게 일을 시키세요. AI 분신이 일감을 받아 오고, 견적을 내고, 일을 끝내요. 돈은 내가 받아요.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0 for the apps, AGPL-3.0 for the server" src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20AGPL--3.0-blue"></a>
  <a href="https://github.com/OpenPeas/openpeas/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/OpenPeas/openpeas"></a>
  <img alt="Platforms: iOS, macOS" src="https://img.shields.io/badge/platforms-iOS%20%7C%20macOS-lightgrey">
  <a href="https://github.com/OpenPeas/openpeas/discussions"><img alt="GitHub Discussions" src="https://img.shields.io/github/discussions/OpenPeas/openpeas"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-Hans.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <strong>한국어</strong> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

<p align="center">
  <a href="https://openpeas.com/ko/">웹사이트</a> ·
  <a href="#빠른-시작">다운로드</a> ·
  <a href="docs/">문서</a> ·
  <a href="#서버-직접-운영하기">셀프 호스팅</a>
</p>

<p align="center"><a href="https://apps.apple.com/app/openpeas/id6842396885"><img src=".github/assets/app-store-ko.svg" height="44" alt="App Store에서 다운로드"></a>&nbsp;&nbsp;<a href="https://openpeas.com/ko/download/"><img src=".github/assets/mac-download-ko.svg" height="44" alt="Mac용 OpenPeas 다운로드"></a></p>

<p align="center"><img src=".github/assets/hero-clone-accept.gif" width="830" alt="Wendy가 내 코드를 스캔하고 분신에게 빵집 주문 페이지를 만들어 달라고 해요. 분신이 가격표대로 1,620달러를 견적하고 Wendy가 좋다고 해요. 휴대폰에서 ‘보기’와 ‘수락’을 누르면 Mac의 Claude Code가 만들기 시작하고, 휴대폰의 진행도 0/4에서 2/4로 함께 올라가요"></p>

**OpenPeas는 나 대신 일하고 돈을 벌어 주는 오픈 소스 AI 분신이에요. 나를 찾아온 사람은 먼저 분신과 이야기해요. 분신이 무엇이 필요한지 듣고, 내 가격표대로 견적을 내고, 일을 준비해 둬요. 휴대폰에서 '수락'을 탭하면 컴퓨터의 Claude Code가 일을 시작해요. 컴퓨터의 Claude Code 창도 모두 휴대폰으로 다루며 일을 맡기고, 진행 상황을 보고, 필요한 결정을 내려요. 연락처에 있는 사람과는 서로 일을 맡길 수 있어요.** OpenPeas는 독립 제품이며 Anthropic이 만들지 않았어요.

OpenPeas는 iPhone 앱과 Mac 앱으로 이루어져 있어요. Claude Code는 내 Mac에서 내 계정으로 실행되고, Mac 앱이 휴대폰과 Claude Code 창(세션) 사이를 이어 줘요. 자료는 계속 내 컴퓨터에 있으니 다른 클라우드 컴퓨터로 옮길 필요가 없어요. 휴대폰과 서버 사이에는 암호화된 메시지만 오가요. 휴대폰 앱, Mac 앱, Claude Code 플러그인, 서버가 모두 오픈 소스이고, 서버는 직접 운영할 수도 있어요.

## 왜 OpenPeas인가요

파일도, 쓰는 앱도, 아이디어도, 하다 만 일도 전부 내 컴퓨터에 있어요. OpenPeas를 쓰면 그 컴퓨터에 있는 AI에게 바로 일을 맡길 수 있어요.

- **일감을 받아 와요.** 디지털 분신은 내 습관과 일, 비즈니스, 가격을 알아요. 다른 사람은 링크 하나로 언제든 분신을 찾아올 수 있어요. 분신이 나를 소개하고, 무엇이 필요한지 듣고, 가격표대로 견적을 내요(견적서에는 내가 확인해야 확정된다고 적혀요). 무엇을 보낼지는 내가 정해요.
- **일은 컴퓨터가 해요.** 일을 수락하거나 휴대폰에 한마디만 하면 컴퓨터에서 Claude Code 창이 열려 일을 시작해요. 한 가지든 열 가지든 동시에 맡길 수 있어요.
- **결정이 필요하면 먼저 찾아와요.** 모든 창의 권한 요청, 질문, 계획이 휴대폰의 목록 하나에 모여요. 창을 하나씩 뒤질 필요 없이 탭 한 번으로 답하면 돼요.
- **사람과 사람 사이에 일을 맡겨요.** 연락처에 있는 사람과 대화하고, 일을 맡길 수 있어요. 양쪽의 AI가 함께 거들어요. 내 AI가 요청을 정리해 전하고, 상대가 일을 마치면 결과를 돌려보내요. 결과는 내가 항목별로 확인해요.

<p align="center"><img src=".github/assets/many-windows-one-list.gif" width="800" alt="Claude Code 창 세 개가 각각 멈춰서 묻는 일이 모두 휴대폰의 목록 하나로 들어와요"></p>

> [!TIP]
> **이런 분께 맞아요:** 일을 받는 프리랜서, 스튜디오, 작은 사업체로서 AI 분신이 고객을 맞고 컴퓨터가 일을 하길 바라는 분. 그리고 내 컴퓨터의 Claude Code를 AI 비서처럼 쓰고, 자리를 비워도 일을 계속 진행하고 싶은 분.
> **이런 분께는 필요 없어요:** 세션을 한 번에 하나만 쓰고 가끔 들여다보기만 한다면 Anthropic 공식 [Remote Control](https://code.claude.com/docs/en/remote-control)로 충분해요. 앱을 하나 더 설치할 필요가 없어요.

## 휴대폰으로 할 수 있는 일

휴대폰에서 Claude Code에 일을 맡기고, 창마다 오는 권한 요청에 답하고, 작업이 어디까지 왔는지 보고, 오늘 할 일을 확인할 수 있어요. 연락처에 있는 사람과 대화하고 일을 맡기는 것도 돼요. 모두 Mac 앱에서도 똑같이 할 수 있고, 양쪽 화면은 늘 같아요. 한쪽에서 답하면 다른 쪽도 바로 바뀌어요.

### 휴대폰에서 Claude Code에 일 맡기기

할 일을 한 문장으로 쓰고 프로젝트를 고르세요. OpenPeas가 컴퓨터에서 Claude Code 창을 열어 그 일을 시작해요. 기본적으로 별도 브랜치에서 작업해요. 모드는 Claude Code 공식 모드와 같아요. **Auto**, **Manual**, **Accept edits**, **Plan**, **Bypass permissions** 중에서 고르고, 처음에는 지난번에 고른 모드로 되어 있어요. 시작한 뒤에도 언제든 바꿀 수 있어요. 작업마다 모델과 생각 깊이도 고를 수 있어요. 무엇을 쓰는지 화면에 늘 표시되고, 처음에는 지난번 선택을 따라요. 시작한 뒤에도 작업 상세에서 바꿀 수 있고, 바꾸면 그 작업에만 적용돼요.

<p align="center"><img src=".github/assets/start-task-from-phone.gif" width="300" alt="휴대폰에서 Claude Code에 새 작업을 맡겨요. 프로젝트 tigers-carpool, 모드 Auto로 할 일을 쓰고 보내기를 탭하면 Mac에서 작업이 시작돼요"></p>

### 모든 창의 권한 요청을 목록 하나에서 승인하기

모든 창에서 오는 권한 요청, 질문, 계획 승인이 **입력 필요**라는 목록 하나에 모여요. 항목마다 어느 창에서 무엇을 하려는지 나오고, 명령은 전체가 그대로 보여요. **허용**이나 **거부**를 탭하면 창이 이어서 일하고, Mac에 있던 같은 항목도 함께 사라져요. 창이 나를 기다리면 휴대폰으로 알림이 오지만, 알림에는 아무 내용도 담기지 않아요.

<p align="center"><img src=".github/assets/ask-and-plan.gif" width="300" alt="휴대폰에서 Claude Code 창의 질문에 답하면 카드가 접혀요. 이어서 다른 창이 쓴 계획을 열고 승인해요"></p>

### 작업이 어디까지 왔는지 한눈에

작업마다 지금 무엇을 하는지, 몇 단계째인지, 어떤 파일을 고쳤는지 나와요. Claude가 병합하거나 릴리스해도 되는지 물으면 휴대폰에서 바로 답할 수 있어요. 오래 걸리는 작업은 밤새 돌려 두고, 아침에 침대에서 결과를 확인하세요.

<p align="center"><img src=".github/assets/task-steps.gif" width="300" alt="휴대폰에서 보는 작업의 단계 목록: 한 단계에 체크 표시가 되고 다음 단계가 시작되면서 2/5가 3/5로 바뀌어요"></p>

### 오늘 할 일 보기

홈 화면 맨 아래에는 오늘의 제안이 있어요. 최근에 한 일을 바탕으로 최대 10개가 나오고, 가장 중요한 3개가 맨 앞에 와요. 제안마다 이유가 붙어 있어요. **시작**을 탭하기 전에는 아무것도 실행되지 않아요. 제안마다 **나중에**(**나중에 할 일**로 옮겨져 처리할 때까지 남아요)와 **무시**도 있어요. Claude가 도울 수 없는 일에는 **시작** 대신 **했어요**가 있어요. 쓸수록 제안이 정확해져요. 내가 무엇을 탭했는지, 내가 고른 이유(**내용이 틀렸어요** 등), **Claude에게 알려 주기**에 쓴 한 줄이 다음 제안을 만들 때 Claude에게 전달돼요. Claude는 **내 습관**도 몇 가지 정리해 두고, 설정에서 보거나 지울 수 있어요. [피드백으로 어떻게 배우나요](https://openpeas.com/learn/make-claude-code-learn-from-feedback)(영어). 5시간 한도와 7일 한도가 얼마나 남았는지는 홈 화면 맨 위에 늘 나와 있어요.

<p align="center"><img src=".github/assets/today-start.gif" width="300" alt="휴대폰 홈 화면 맨 아래의 오늘의 제안: 첫 번째 제안(결제가 왜 2.7배 느려졌는지 확인)에서 시작을 탭하면 할 일이 미리 채워진 새 작업이 열리고, 보내면 실행돼요"></p>

### Dynamic Island와 잠금 화면에서 바로 답하기

결정할 일이 생기면 iPhone의 Dynamic Island와 잠금 화면에 OpenPeas가 나타나요. 길게 누르면 앱을 열지 않고 **허용**이나 **거부**를 탭할 수 있어요. 잠금 화면에는 기다리는 일이 몇 개인지와 **열기**만 보이고, 무슨 일인지는 나오지 않아요.

<p align="center"><img src=".github/assets/dynamic-island-allow.gif" width="300" alt="앱 밖에 있을 때 Dynamic Island에 기다리는 일 3건이 떠요. 길게 눌러 TestFlight 업로드에서 ‘허용’을 탭하면 2건이 되고, 다음 항목은 질문이에요"></p>

### 스크린샷 보내기, 작업 멈추기

사진, 스크린샷, 동영상 등 어떤 파일이든 100MB까지 창에 보낼 수 있어요. 보낸 파일은 보기만 하고 고치거나 지우지 말라고 창에 함께 알려 줘요. **■ 멈추기**를 한 번 탭하면 컴퓨터의 작업이 백그라운드 명령까지 함께 멈춰요. 입력하기 귀찮으면 마이크를 탭하고 말해도 돼요. 말한 내용이 글자로 바뀌어 입력란에 들어가니, 확인하고 보내면 돼요.

<p align="center"><img src=".github/assets/send-screenshot-to-window.gif" width="300" alt="위젯 작업에 휴대폰으로 스크린샷을 보내요. 오후 6시인데 홈 화면 위젯에는 어젯밤 메뉴가 그대로 떠 있어요. 스크린샷이 Mac에 도착하고, Claude가 이미지를 보고 오후 4시에 새로 고침이 안 된 이유를 찾아내요"></p>

### 동료와 대화하고, 일 맡기기

이메일로, 또는 상대의 코드를 스캔해서 연락처를 추가해요. 상대가 수락하면 대화하고, 사진과 파일을 보내고, 서로 일을 맡길 수 있어요. 원하는 것을 한 문장으로 말하면 내 컴퓨터의 AI가 프로젝트를 살펴보고, 모르는 건 먼저 나에게 물은 뒤 요청서를 써요. ‘어디까지 하면 끝인지’ 체크리스트도 붙여요. 내가 확인해야 보내져요. 상대가 **수락**을 탭하면 상대 Mac의 Claude Code가 일을 해요. 돌아온 결과는 내가 항목별로 확인해요. 작업에 연락처를 추가할 수도 있어요. 휴대폰이나 Claude Code 터미널 창에서 `@`와 이름을 입력하면 그 말은 Claude가 아니라 그 사람에게 가요.

연락처는 휴대폰과 Mac 양쪽에 있어요. 요청서를 쓰고 실제로 일하는 건 Mac에서 해요.

<p align="center"><img src=".github/assets/contacts-entrust.gif" width="300" alt="Jordan Reed와의 대화에서 내 Mac의 AI가 요청서를 써 둬요. 쇼핑 목록에서 이미 찬장에 있는 물건은 숨기는 일이고, 끝났다고 볼 기준도 붙어 있어요. 열어서 확인하고 Jordan에게 보내요. Jordan이 결과를 돌려보내면 항목별로 확인하는데, 항목마다 내 AI가 먼저 검토해 둬요"></p>

### 분신이 나를 찾아온 사람을 대신 맞이하기

`openpeas.com/u/` 뒤에 내가 고른 이름을 붙인 링크 하나를 알려 주세요. 상대는 앱을 설치하지 않고 브라우저에서 바로 나를 찾을 수 있어요. 분신은 내 Mac에 있는 AI이고, 내가 알려 준 내용을 바탕으로 답해요. 답장은 먼저 써서 나에게 보여 주고, 내가 **보내기**를 탭해야 나가요. 찾아온 사람에게는 AI라는 사실과, 내가 대화를 모두 볼 수 있다는 사실을 알려요. Mac의 **설정** › **내 분신**에서 설정해요. 웹에서 나누는 이 대화는 종단 간 암호화되지 않아요. [무슨 뜻인지 자세히 보기](#서버가-볼-수-있는-것과-볼-수-없는-것).

<p align="center"><img src=".github/assets/clone-reply.gif" width="300" alt="누군가 웹 링크로 찾아와 웹사이트를 다음 주말까지 열 수 있는지 물어요. 분신이 답장을 써 두고, 내가 ‘보내기’를 탭해야 나가요"></p>

### Mac 메뉴 막대에서 모든 Claude Code 창을 한눈에

OpenPeas는 Mac 메뉴 막대에 있어요. 결정할 일이 생기면 아이콘에 개수가 뜨고, 클릭해서 바로 답하면 돼요. 메인 창에서는 작업마다 바뀐 코드를 보고 모든 설정을 관리할 수 있어요. 컴퓨터 앞에 있을 때는 휴대폰이 조용하고, 자리를 비운 뒤에야 휴대폰으로 알려요. Mac 알림에는 작업 이름만 나오니 화면을 공유하는 중이어도 괜찮아요.

<p align="center"><img src=".github/assets/mac-menu-bar.gif" width="800" alt="Mac에 ‘Ship 2.4 to TestFlight needs you’ 알림이 뜨고 OpenPeas 메뉴 막대 아이콘이 3이 돼요. 메뉴 막대 창을 열어 업로드 항목에서 ‘허용’을 클릭하면 2가 돼요"></p>

<p align="center"><img src=".github/assets/mac-main-window.gif" width="800" alt="Mac의 OpenPeas 메인 창: 왼쪽 카드에서 ‘허용’을 클릭하면 오른쪽에 있는 그 작업의 Claude Code 터미널이 이어서 실행돼요"></p>

**Mac에 부담이 거의 없어요.** Claude Code 창 23개를 열어 둔 채 OpenPeas를 메인 창 없이 메뉴 막대에만 두었을 때, OpenPeas 앱은 CPU 약 0%와 메모리 22MB, 백그라운드 서비스는 CPU 약 2.6%와 46MB를 썼어요. 둘 사이에는 바뀐 부분만 오가고, 보이지 않는 창은 새로 고침을 멈추며, 작업에서 바뀐 줄처럼 큰 내용은 열 때만 읽어요. 테스트에 속도와 메모리 상한이 정해져 있어서, OpenPeas를 느리게 하거나 무겁게 만드는 변경은 테스트를 통과하지 못해요.

기능별 자세한 설명: [웹사이트의 기능 페이지](https://openpeas.com/features/)(영어).

## OpenPeas의 동작 방식

OpenPeas는 종단 간 암호화된 중계 서버를 거쳐 휴대폰과 컴퓨터의 Claude Code 창을 이어 줘요. Claude Code는 그대로 내 컴퓨터에서 내 계정으로 실행돼요. OpenPeas는 그 주위에 네 가지 구성 요소를 더하고, 각 구성 요소는 한 가지 일만 맡아요.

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

| 구성 요소 | 맡은 일 | 절대 하지 않는 일 |
|---|---|---|
| **Claude Code 창** | 평소처럼 내 컴퓨터에서 실제 작업을 해요. | — |
| **플러그인** | 모든 Claude Code 창 안에서 실행돼요. 창이 무엇을 하는지 알리고, 내 답을 창에 넘겨요. | 키를 갖지 않고, 혼자 답하지도 않아요. Mac 앱이 응답하지 않으면 손을 떼고, Claude Code가 컴퓨터에서 직접 나에게 묻게 해요. |
| **Mac 앱** | 모든 기록의 원본이에요. 창, 작업, 카드, 설정이 전부 여기에 기록돼요. 중계 서버에 연결하고, 암호화와 복호화를 하고, 새 Claude Code 창을 열어요. Rust로 만든 코어가 백그라운드에서 돌고, Swift로 만든 앱이 메뉴 막대 창과 메인 창을 그려요. | 알아볼 수 있는 내용은 무엇도 서버로 보내지 않아요. |
| **중계 서버** | 휴대폰과 Mac 사이, 나와 연락처 사이에서 암호화된 메시지를 전달하고, 계정과 푸시 알림을 맡아요. | 이 메시지를 읽지 않아요. 키가 없어요. |
| **휴대폰 앱** | Mac 앱이 보내 준 내용을 보여 주고, 내 답을 돌려보내요. 나와 연락처의 대화도 저장해요. | 내 창에 관한 일을 혼자 결정하지 않아요. |

**모든 일에는 결정권자가 하나뿐이에요.** Mac 앱이 기록의 원본이고, 플러그인은 알리고 실행하며, 중계 서버는 전달만 하고, 휴대폰은 보여 주고 보내기만 해요. 휴대폰과 Mac에서 같은 카드에 동시에 답하면 Mac 앱에 먼저 도착한 답이 채택되고, 다른 쪽에는 누가 처리했는지 표시돼요.

**휴대폰이 직접 저장하는 건 연락처뿐이에요.** 사람 사이의 메시지는 상대의 기기마다 따로 암호화되어, 상대 기기가 가져갈 때까지 서버의 메일함에서 기다려요. 휴대폰은 이 메시지를 직접 주고받고 암호화된 데이터베이스에 저장하니, Mac이 켜져 있지 않아도 돼요. 요청서 쓰기, 돌아온 결과 확인하기, 분신의 답장 쓰기는 Claude가 실행되는 Mac이 있어야 해요.

**휴대폰에서 ‘허용’을 탭하면 일어나는 일:**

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

**코드는 컴퓨터 밖으로 나가지 않아요.** 휴대폰과 서버 사이에는 메시지만 오가요. 그래서 휴대폰이 Mac에 닿으려면 Mac이 켜져 있고, 잠들지 않았고, 인터넷에 연결되어 있어야 해요. 작업이 돌아가는 동안에는 OpenPeas가 Mac이 잠들지 않게 해요(덮개를 닫으면 잠자기에 들어가요).

전체 설계: [docs/architecture.md](docs/architecture.md)(영어). 메시지 형식과 테스트 벡터: [docs/protocol.md](docs/protocol.md)(영어). 개발자가 아니어도 읽기 쉬운 설명: [OpenPeas의 동작 방식](https://openpeas.com/ko/open-source#how-it-works).

## 보안과 개인정보

OpenPeas는 종단 간 암호화를 쓰고, Claude 로그인 정보에는 손대지 않으며, 아무도 답하지 않은 요청을 승인으로 치지 않아요. 휴대폰에서 명령을 승인한다는 건 내 컴퓨터에서 그 명령을 실행한다는 뜻이에요. 그래서 OpenPeas는 세 가지 원칙을 지켜요. 문서로 공개된 인터페이스만 쓰고, 중요한 결정은 나에게 맡기며, 누구도 나를 사칭할 수 없게 해요.

### 종단 간 암호화

<p align="center"><img src=".github/assets/end-to-end-encryption.gif" width="800" alt="메시지가 휴대폰에서 암호화되고, OpenPeas 서버를 지날 때는 알아볼 수 없는 글자이다가, Mac에 도착해서야 풀려요"></p>

- **표준 알고리즘만 쓰고, 직접 만든 건 없어요.** 키 합의에는 X25519를 쓰고, HKDF-SHA256과 AES-256-GCM을 함께 써요. 기기마다 Ed25519로 서명해요.
- **개인 키는 기기 밖으로 나가지 않아요.** iOS 키체인이나 macOS 키체인에 저장되고, 서버를 거치지 않아요.
- **서버가 암호화를 바꿔치기할 수 없어요.** 암호화 코드는 앱에 들어 있고, 서버에서 내려받지 않아요. 내 기기끼리, 또는 나와 연락처 사이에 오가는 내용을 풀 코드가 서버에는 아예 없어요.
- **재전송 공격을 막아요.** 모든 명령에는 ID와 시각이 붙어요. 같은 명령이 두 번 실행되는 일은 없고, 만료된 명령은 절대 실행되지 않아요.
- **연락처 사이도 마찬가지예요.** 기기마다 사람과 주고받는 데 쓰는 키가 따로 있어요. 내 계정이 내 기기 목록에 서명하기 때문에, 나 몰래 추가된 기기는 내 연락처 쪽에서 인정하지 않아요. 상대의 코드를 스캔해서 연락처를 추가할 때는 서버가 상대의 키를 바꿔치기하지 않았는지도 앱이 확인해요.

소스: [`crates/crypto`](crates/crypto). 휴대폰은 같은 방식을 TypeScript로 구현하고, 양쪽 모두 [`docs/protocol/vectors/`](docs/protocol/vectors/)에 있는 같은 테스트 벡터로 검증해요.

### 페어링과 새 휴대폰

- **스캔하면 연결돼요.** Mac에 공개 키가 담긴 QR 코드가 나와요. 휴대폰 앱으로 스캔하면 그 Mac이 내 계정에 연결돼요. 코드는 5분마다 바뀌어요. 연결되면 어느 계정에 연결됐는지 Mac에 나와요. 내 계정이 아니라면 **내가 아님, 연결 해제**를 클릭하세요.
- **비밀번호가 유출되어도 내 Mac은 안전해요.** 새 휴대폰이 내 계정에 로그인해도, Mac 앞에서 **허용**을 클릭하기 전에는 그 Mac을 쓸 수 없어요. 그 전에 양쪽에 같은 6자리 숫자가 나오니 맞는지 확인하세요. 이 설정의 이름은 **새 휴대폰은 내 허용 필요**이고, 기본으로 켜져 있어요.
- **어느 기기에서든 다른 기기를 제거할 수 있어요.** 제거한 휴대폰은 바로 연결이 끊겨요.

<p align="center"><img src=".github/assets/new-phone-six-digit-check.gif" width="800" alt="새 휴대폰이 로그인하면 Mac이 허용할지 묻고, 양쪽에 같은 6자리 숫자가 나와 맞춰 볼 수 있어요"></p>

> [!NOTE]
> **그래도 서버를 믿어야 하는 부분.** 종단 간 암호화가 지키는 건 메시지 내용이에요. 페어링할 때 공개 키를 서버에서 받아 오는 경우가 두 가지 남아 있어요. 하나는 **새 휴대폰은 내 허용 필요**를 껐을 때, 다른 하나는 새 Mac을 추가하면서 계정의 다른 휴대폰을 선택된 채로 둘 때예요. 휴대폰이 Mac의 QR 코드를 직접 스캔했다면, 그 Mac의 공개 키는 더 이상 서버에 기대지 않아요. 저희 서버를 전혀 믿고 싶지 않다면 [서버를 직접 운영하세요](#서버-직접-운영하기).

### 서버가 볼 수 있는 것과 볼 수 없는 것

| 서버가 저장하는 것 | 서버가 볼 수 없는 것 |
|---|---|
| 로그인 이메일(암호화해서 저장)과 로그인 방식 | 내 코드와 변경 사항 |
| 계정에 있는 기기와 각 기기의 공개 키 | 창이 실행하려는 명령 |
| 푸시 알림용 기기 토큰 | Claude와 나눈 대화 |
| 아직 전달되지 않은 메시지: 암호화된 상태로, 전달되면 바로 지우고 최대 7일까지만 보관 | 창에 보낸 사진과 파일 |
| 로그인, 기기 추가, 온라인 상태가 된 시각 | 매일 제안과 제안에 대한 내 피드백 |
| 비밀번호(scrypt 해시로만 저장) | Claude 계정과 로그인 정보 |
| 내 연락처가 누구인지, 언제 얼마나 주고받는지 | 연락처와 앱에서 쓰고, 보내고, 맡긴 내용, 그리고 상대에게 보여 주는 이름과 프로필 사진 |
| 분신에게 공개 주소를 정했다면: 주소에 쓴 이름, 공개 이름, 프로필 사진, 소개 | 분신이 나에 대해 아는 것, 찾아온 사람에 대해 기억하는 것. 이건 내 Mac에만 있어요 |
| 웹에서 분신과 나눈 대화와 그 안의 파일: 서버가 가진 키로 암호화 | |

일반 푸시 알림에는 ‘2건이 기다리고 있습니다’, ‘새 메시지가 있습니다’처럼 정해진 문구만 들어가요. 프로젝트 이름, 명령, 파일 이름은 들어가지 않고, 일반 알림에서 바로 승인할 수도 없어요.

> [!IMPORTANT]
> **첫 번째 예외: Dynamic Island와 잠금 화면.** 앱이 열려 있지 않을 때 이 둘을 갱신하는 방법은 Apple 푸시뿐이에요. 그래서 짧은 문구 몇 개가 평문으로 Apple과 저희 푸시 중계 서버를 거쳐요. 작업 이름, 컴퓨터 이름, 무엇을 결정해야 하는지 적은 한 줄, 명령 앞부분 60자 정도예요. 비밀번호, 키, 토큰이 들어 있는 것처럼 보이는 명령은 한 글자도 보내지 않아요. 명령 전문, 코드, 계획, 대화, 파일은 푸시에 들어가지 않아요. 앱의 **나**에서 끌 수 있고, 서버를 직접 운영한다면 모든 사용자에게 한 번에 끌 수 있어요.

<p align="center"><img src=".github/assets/dynamic-island-what-is-shown.png" width="800" alt="펼친 Dynamic Island: 왼쪽은 평문으로 Apple과 푸시 중계 서버를 거치는 짧은 문구, 오른쪽은 푸시에 절대 들어가지 않는 내용이에요"></p>

> [!IMPORTANT]
> **두 번째 예외: 음성 입력.** 말로 입력하면 녹음을 먼저 글자로 바꿔야 해서, 이 부분은 종단 간 암호화되지 않아요. 녹음은 저희 서버를 거쳐 음성 인식 서비스 Soniox로 가요. 저희 서버는 변환하는 동안에만 녹음을 메모리에 두고, 디스크나 로그에는 쓰지 않아요. Soniox는 변환이 끝나면 바로 지우고 학습에 쓰지 않아요. 컴퓨터에는 글자만 가고, 직접 입력할 때와 똑같이 암호화돼요. 키보드로 직접 입력하면 이 과정은 없어요. 서버를 직접 운영한다면 다른 서비스로 바꾸거나 음성 입력을 끌 수 있어요.

> [!IMPORTANT]
> **세 번째 예외: 웹에서 분신과 나누는 대화.** 브라우저는 앱처럼 키를 보관할 수 없어서, 이 대화는 종단 간 암호화되지 않아요. 서버가 암호화해서 저장하지만 키도 서버가 갖고 있어서, 서버는 내용을 읽을 수 있어요. 그래야 양쪽 모두 어느 브라우저에서든 대화를 다시 열 수 있어요. 거기서 주고받은 파일도 마찬가지예요. 공개 주소를 정하지 않고 다른 사람의 분신을 찾아가지도 않는다면 이 부분은 해당되지 않아요. 앱에서 연락처와 나누는 대화는 여기에 해당하지 않아요.

### Claude Code 문서에 공개된 인터페이스만 사용

OpenPeas는 Anthropic이 문서로 공개한 방법으로만 Claude Code에 연결해요. 내 계정과 수정하지 않은 Claude Code를 그대로 써요.

| OpenPeas가 하는 일 | 사용하는 공개 인터페이스 |
|---|---|
| 창마다 무엇을 하는지 보고, 내 답을 넘기기 | [플러그인](https://code.claude.com/docs/en/plugins), [Mods](https://code.claude.com/docs/en/plugins/mods/overview), [훅](https://code.claude.com/docs/en/hooks) |
| 실행 중인 창 목록 보기 | `claude agents --json`([Agent view](https://code.claude.com/docs/en/agent-view)) |
| 휴대폰에서 새 작업 시작하기 | `claude --bg --name`(내가 쓴 첫 줄이 세션 이름이 되고, 데스크톱 앱에서도 같아요) |
| OpenPeas를 설치하기 전에 했던 작업을 열 때 그 대화 보기, 내 Claude Code에서 쓸 수 있는 모델·기본 슬래시 명령·에이전트 목록 가져오기 | Mac 앱에 들어 있는 [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)(Apple 실리콘): `listSessions`, `getSessionMessages`(작업을 열 때만 읽고 저장하지 않음), `supportedModels`, `supportedCommands`, `supportedAgents` |
| 매일 제안 | Mac에서 잠시 자리를 비우면 [`claude -p`](https://code.claude.com/docs/en/headless)로 내 Claude Code를 실행해요. 내 사용량으로 돌고, 기본으로 켜져 있어요(끌 수 있어요). 매번 최근 작업, **내 습관**, 지난 30일 동안 제안을 어떻게 처리했는지를 넘기고, 이 내용은 모두 내 Mac에만 저장돼요 |
| 요청서 쓰기, 돌아온 결과 확인하기, 분신의 답장 쓰기 | 마찬가지로 `claude -p`를 내 사용량으로 실행하고, 도구는 모두 꺼 둬요. 넘겨준 글만 볼 수 있어요 |

<sub>링크는 2026년 11월 10일에 확인했어요(링크한 문서는 영어예요).</sub>

**OpenPeas가 절대 하지 않는 일:**

- Claude 로그인 정보를 읽거나, 저장하거나, 다른 곳으로 보내기
- 문서에 없는 인터페이스를 쓰거나 Claude Code의 내부 파일 읽기
- 나 대신 Claude Code 화면을 여기저기 클릭하기
- 직접 AI 모델 호출하기(음성을 글자로 바꿀 때만 예외예요. 위를 참고하세요)
- ‘모든 권한 건너뛰기’ 스위치를 따로 만들기(Bypass permissions는 Claude Code의 공식 모드이고, Claude Code에서 먼저 켜야 쓸 수 있어요)

**작업을 방해하지 않아요.** 내가 Claude Code에 정해 둔 권한 규칙이 먼저 적용되고, 그걸로 정해지지 않은 일만 휴대폰에 물어요. OpenPeas가 꺼져 있거나, 고장 났거나, 인터넷이 끊겨도 Claude Code는 평소처럼 컴퓨터에서 나에게 물어요. 아무도 답하지 않은 일이 승인으로 처리되는 경우는 없어요.

### 권한 모드

OpenPeas의 권한 모드는 Claude Code 공식 모드 그대로예요. 이름도 뜻도 공식 모드를 따라요. **Auto**(허용할지 Claude Code가 스스로 판단), **Manual**(무엇이든 바꾸기 전에 먼저 물음), **Accept edits**(파일 수정은 묻지 않고, 나머지는 물음), **Plan**(먼저 계획을 내고, 내가 동의하면 시작), **Bypass permissions**(아무것도 묻지 않음. Claude Code에서 먼저 켜야 쓸 수 있어요). 새 작업은 지난번에 고른 모드로 시작해요. 한 번도 고른 적이 없으면 이 컴퓨터에서 가장 최근에 쓴 창의 모드를 따르고, 그것도 없으면 Auto예요. 시작한 뒤에도 휴대폰과 Mac에서 언제든 바꿀 수 있고, 바꾸면 컴퓨터에 있는 그 창의 모드가 바로 바뀌어요.

OpenPeas는 스스로 어떤 명령도 거부하지 않고, 제한을 따로 더하지도 않아요. 허용 여부는 Claude Code와 내가 정한 권한 규칙이 정하고, 나에게 물어야 하는 일은 휴대폰으로 보내 물어요.

취약점 신고: [SECURITY.md](SECURITY.md)(영어). 전체 보안 모델: [docs/security-model.md](docs/security-model.md)(영어). 개발자가 아니어도 읽기 쉬운 설명: 웹사이트의 [보안](https://openpeas.com/ko/security), [개인정보](https://openpeas.com/ko/privacy).

## 다른 방법과 비교

휴대폰으로 Mac의 여러 Claude Code 창을 다루고, 나를 대신해 사람을 맞이하는 분신과 연락처끼리 일을 맡기는 기능까지 원한다면 OpenPeas를 고르세요. 세션 하나만 쓴다면 Anthropic의 Remote Control이 더 간단해요. 흔히 쓰는 방법을 비교하면 이래요.

| | OpenPeas | [Remote Control](https://code.claude.com/docs/en/remote-control) | [Happy](https://github.com/slopus/happy) | SSH + tmux |
|---|---|---|---|---|
| **만든 곳** | 독립 제품, 오픈 소스 | Anthropic | 독립 제품, 오픈 소스(MIT) | 직접 구성 |
| **설치할 것** | 휴대폰 앱과 Mac 앱 | 따로 없음: Claude 앱이나 브라우저 | 휴대폰 앱과 `happy` 명령줄 도구 | 휴대폰의 SSH 앱, tmux, 그리고 컴퓨터에 접속할 방법(VPN 등) |
| **다루는 세션** | Mac의 모든 Claude Code 창(데스크톱 앱과 터미널 모두) | 기능을 켠 세션(`/remote-control`, 또는 `/config`에서 모든 세션에 켜기) | 터미널에서 `happy claude`로 시작한 세션 | tmux 안에서 실행 중인 세션 |
| **여러 창을 한꺼번에** | 모든 창이 **입력 필요** 목록 하나를 같이 써요 | 서버 모드에서 최대 32개 세션을 동시에. 아니면 세션마다 켜야 해요 | 문서에 없음 | 한 번에 터미널 하나 |
| **창이 나를 기다릴 때 푸시 알림** | 있음 | 있음 | README에 없음 | 없음 |
| **매일 제안** | 있음 | 없음 | 없음 | 없음 |
| **디지털 분신, 연락처, 일 맡기기** | 있음 | 없음 | 없음 | 없음 |
| **데이터 경로** | 종단 간 암호화, 저희 중계 서버나 내 서버를 거침 | TLS로 Anthropic API를 거침. 연결 중에는 대화 기록이 Anthropic 서버에 저장됨 | 종단 간 암호화, Happy의 중계 서버를 거침 | SSH로 컴퓨터에 바로 연결 |
| **서버 직접 운영** | 가능 | 불가능 | 가능(저장소에 중계 서버가 있음) | 필요 없음 |
| **다른 코딩 AI** | 지원 안 함, Claude Code만 | 지원 안 함 | 지원, Codex 포함 | 터미널에서 실행되는 것이면 무엇이든 |
| **컴퓨터** | 첫 버전은 Mac만 | Claude Code가 실행되는 곳이면 어디든 | `happy`가 실행되는 곳이면 어디든 | SSH로 접속할 수 있는 기기면 어디든 |

**무엇을 써야 할까요?**

- **세션 하나를 가끔 들여다보는 정도라면:** **Remote Control**을 쓰세요. Anthropic이 공식으로 만들었고, 따로 설치할 게 없어요. 휴대폰에 Claude 앱이 이미 있을 수도 있어요.
- **모든 걸 직접 관리하고 서드파티는 쓰고 싶지 않다면:** **SSH + tmux**는 어디서나 되지만, 작은 화면에서 터미널에 입력해야 하고 알림도 없어요.
- **Mac의 Claude Code를 내 AI 비서로 쓰고, 자리에 없어도 일을 진행하고, 분신과 연락처까지 쓰고 싶다면:** **OpenPeas**가 바로 그런 분을 위해 만들어졌어요. Mac에서 실행되고(Windows 앱은 계획 중), Linux는 지원하지 않으며, Claude Code만 지원해요.

<sub>다른 도구에 관한 내용은 각 도구의 문서와 README를 2026년 11월 10일에 확인한 거예요. 바뀐 내용이 있다면 [issue로 알려 주세요](https://github.com/OpenPeas/openpeas/issues). 더 자세한 비교(영어): [Remote Control과 비교](https://openpeas.com/compare/couchship-vs-claude-code-remote-control), [Happy와 비교](https://openpeas.com/compare/couchship-vs-happy), [SSH + tmux와 비교](https://openpeas.com/compare/couchship-vs-ssh-tmux).</sub>

## 빠른 시작

세 단계, 5분 정도면 시작할 수 있어요. 설정 파일을 고칠 필요도, 개발 도구를 설치할 필요도 없어요.

1. **휴대폰 앱을 설치하고 로그인하세요.** [App Store](https://apps.apple.com/app/openpeas/id6842396885)에서 ‘OpenPeas’를 받으세요. Apple, Google, 이메일로 로그인할 수 있어요. 이건 OpenPeas 계정이고, Claude 계정과는 별개예요.
2. **Mac에 OpenPeas를 설치하세요.** [내려받아](https://openpeas.com/ko/download) 여세요. Claude Code에 무엇을 추가하는지 보여 주면 **추가**를 클릭하세요. Mac에서는 로그인하지 않아요.
3. **Mac에 뜬 코드를 스캔하세요.** 휴대폰 앱에서 **스캔**을 탭하고 Mac의 QR 코드를 스캔하면 끝이에요.

휴대폰은 나중에 연결해도 괜찮아요. Mac에서 **추가**를 클릭한 뒤 **먼저 이 Mac에서 쓰기**를 고르면, 모든 창과 결정할 일이 바로 Mac에 보여요. 메인 창, 메뉴 막대 창, **설정 › 휴대폰과 컴퓨터**, OpenPeas 메뉴 중 어디서든 **휴대폰 연결**을 클릭하면 돼요.

OpenPeas를 설치하기 전부터 열려 있던 Claude Code 창은 한 번 다시 열어야 모든 기능을 쓸 수 있어요. 어떤 창인지는 OpenPeas가 알려 줘요.

| 필요한 것 | 버전 |
|---|---|
| iPhone과 iPad | iOS 15.1 이상. Dynamic Island와 잠금 화면은 iOS 17.2 이상이 필요해요. iPad에서도 같은 앱을 쓰고, 화면에 맞게 레이아웃이 바뀌어요. |
| Mac | macOS 14 이상, Apple 실리콘과 Intel 모두 지원 |
| Claude Code | 2.1.317 이상, 데스크톱 앱이나 터미널, 내 계정으로 로그인 |

Mac 앱은 Mac App Store에 없어요. App Store 앱은 Claude Code를 실행할 수 없기 때문이에요. Apple의 서명과 공증을 받았고, 자동으로 업데이트돼요.

단계별 가이드(영어): [Mac에 설치하기](https://openpeas.com/guides/install-mac), [휴대폰 페어링](https://openpeas.com/guides/pair-phone), [첫 작업](https://openpeas.com/guides/first-task).

## 서버 직접 운영하기

OpenPeas 서버는 직접 운영할 수 있어요. 저희가 운영하는 것과 똑같은 코드를 `docker compose` 파일 하나로 띄우면 돼요. 계정과 메시지는 내 서버에 남고, 휴대폰과 Mac은 저희 서버 대신 내 서버에 연결해요.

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

**기기를 내 서버에 연결하세요.**

- **Mac:** OpenPeas 설정에 내 서버 주소를 입력하세요. 그다음부터는 QR 코드에 그 주소가 담겨요.
- **휴대폰:** 로그인 화면에서 **내 서버 사용**을 탭하고 Mac의 코드를 스캔하세요. 한 글자도 입력할 필요가 없어요.

<p align="center"><img src=".github/assets/use-your-own-server.gif" width="800" alt="휴대폰 로그인 화면에서 ‘내 서버 사용’을 탭하고 Mac의 코드를 스캔하면, 직접 운영하는 서버 주소가 입력 없이 자동으로 들어와요"></p>

**푸시 알림은 이때도 저희 푸시 중계 서버를 거쳐요.** Apple은 앱 배포자가 서명한 푸시만 받기 때문에, 직접 운영하는 서버는 푸시를 바로 보낼 수 없어요. 푸시 중계는 무료이고, 서버당 하루 1만 건까지 보낼 수 있어요(더 필요하면 문의하세요). 푸시에 필요한 정보(기기 ID, 플랫폼, Live Activity 토큰을 포함한 푸시 토큰, 남용을 막기 위한 횟수)만 저장하고, 메시지는 절대 저장하지 않아요. 항목별 보관 기간은 [개인정보 처리방침](https://openpeas.com/ko/legal/privacy-policy)에 있어요. 위에서 설명한 잠금 화면 문구도 여기를 거쳐요. 서버 설정에서 끄면 개수만 보내요.

**연락처는 따로 설정할 필요가 없어요.** 서버를 띄우면 대화와 일 맡기기를 바로 쓸 수 있어요. 웹에서 분신과 대화하는 기능은 서버 전용 키 세 개를 먼저 설정해야 켜져요. 명령은 [가이드 3.5절](docs/self-hosting.md#35-contacts-and-clones)(영어)에 있어요.

**관리 콘솔.** 서버에는 웹 관리 콘솔이 함께 들어 있어요. 계정을 찾고, 정지하고, 삭제하고, 기기를 제거하고, 기기 수 한도를 바꾸고, 분신이 만든 페이지나 분신의 공개 주소를 내리고, 가입자 수와 온라인 컴퓨터 수를 볼 수 있어요. 관리자는 메시지를 읽을 수 없고, 사용자인 척 명령을 승인할 수도 없어요. 관리자가 한 일은 모두 기록되고, 그 기록은 고칠 수 없어요.

<p align="center"><img src=".github/assets/admin-console.png" width="800" alt="직접 운영하는 서버의 관리 콘솔: 계정 하나의 상세 정보와 기기. 메시지 내용은 어디에도 없어요"></p>

서버는 AGPL-3.0 라이선스예요. 전체 가이드, 백업, 업그레이드: [docs/self-hosting.md](docs/self-hosting.md)(영어), [웹사이트의 셀프 호스팅 가이드](https://openpeas.com/guides/self-host-server)(영어).

## 저장소 구성과 기술 스택

OpenPeas의 모든 부분이 이 저장소에 있어요. 휴대폰 앱은 React Native, Mac 앱은 Swift, 코어는 Rust, Claude Code 플러그인은 TypeScript, 서버는 Node로 만들었어요.

| 경로 | 내용 | 사용 기술 |
|---|---|---|
| [`apps/mobile`](apps/mobile) | 휴대폰 앱(iPhone, iPad) | TypeScript, React Native. Dynamic Island 위젯은 Swift |
| [`apps/desktop/mac`](apps/desktop/mac) | Mac 앱: 메뉴 막대 창, 메인 창, 페어링, 알림. 코어가 알려 주는 대로 그리기만 해요 | Swift, SwiftUI, AppKit |
| [`crates/core`](crates/core) | 컴퓨터에서 도는 백그라운드 프로그램: 저장, 중계 서버와 계정 서비스 연결, 플러그인과 앱의 로컬 연결, Claude Code 실행 | Rust |
| [`crates/ledger`](crates/ledger) | 기록의 원본과 그 규칙: 창, 작업, 카드, 버전. I/O는 전혀 하지 않아요 | Rust |
| [`crates/crypto`](crates/crypto) | 종단 간 암호화 봉투, 기기 서명, 페어링 확인 | Rust, RustCrypto |
| [`crates/protocol`](crates/protocol) | 구성 요소 사이에 오가는 모든 메시지 | Rust |
| [`plugin`](plugin) | Claude Code 플러그인. 모든 창에 로드돼요 | TypeScript |
| [`packages/protocol`](packages/protocol) | 플러그인과 휴대폰 앱이 함께 쓰는 TypeScript 타입 | TypeScript |
| [`services/account`](services/account) | 계정, 페어링, 중계 서버 자격 증명, 암호화된 파일 조각, 푸시, 연락처 사이의 메일함, 웹에서 분신과 나누는 대화 | TypeScript(Node), PostgreSQL, Mosquitto |
| [`services/push-relay`](services/push-relay) | 모든 서버가 Apple로 푸시를 보낼 때 거치는 푸시 중계. 푸시 토큰만 저장하고 메시지는 저장하지 않아요 | TypeScript(Node), PostgreSQL |
| [`apps/admin`](apps/admin) | 관리 콘솔 웹 페이지. 계정 서비스가 `/admin`에서 제공해요 | HTML, JavaScript |
| [`deploy`](deploy) | 직접 운영용 Docker Compose: HTTPS 프록시, 백업되는 데이터베이스, 중계 서버, 모니터링 | Docker Compose |
| [`docs`](docs) | 아키텍처, 보안 모델, 프로토콜, 셀프 호스팅(영어) | Markdown |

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

아래 규칙은 약속이 아니라 의존성 구조로 강제돼요.

- `protocol`은 저희 코드의 다른 어떤 구성 요소에도 의존하지 않아요. 모든 구성 요소가 이걸로 서로 메시지를 주고받아요.
- `ledger`에는 순수한 로직만 있어요. 이벤트가 들어가면 상태가 나올 뿐이에요. 규칙 하나하나를 Claude Code, 휴대폰, 중계 서버 없이 따로 테스트할 수 있어요.
- 컴퓨터의 모든 I/O는 `core`에 있어요. 그래서 Mac 앱 창을 모두 닫아도 계속 돌아가요.
- Mac 앱은 상태를 갖지 않고 아무것도 결정하지 않아요. 코어의 상태를 그리고, 클릭을 코어에 넘길 뿐이에요.
- `plugin`은 키를 갖지 않고, 혼자 답하지도 않아요. 코어가 응답하지 않으면 Claude Code가 평소처럼 나에게 물어요.
- 앱끼리 주고받는 내용을 풀 코드가 서버에는 없어요. 규칙으로 막은 게 아니라 구조상 풀 수가 없어요. 웹에서 분신과 나누는 대화는 예외예요. 이 부분의 코드는 `services/account/src/web`에 있고 서버 자체의 키를 써요.

## 소스에서 빌드하기

OpenPeas의 모든 부분은 Mac에서 빌드할 수 있어요. iOS 앱과 Mac 앱은 macOS에서만 빌드돼요.

| 도구 | 버전 |
|---|---|
| Node | 26(`.node-version` 참고) |
| pnpm | 12(`npm install -g pnpm@12`) |
| Rust | `rust-toolchain.toml`에 적힌 버전([rustup](https://rustup.rs)을 먼저 설치) |
| Xcode | 27, iOS 시뮬레이터 포함 |
| XcodeGen | 최신 버전(`brew install xcodegen`). Mac 앱의 Xcode 프로젝트를 만들어요 |
| CocoaPods | 1.17, Bundler로 설치 |
| PostgreSQL과 Mosquitto | 16과 최신 버전. 서버 테스트용 |
| Claude Code | 최신 버전 |

```sh
npm install -g pnpm@12 && pnpm install   # phone app, plugin, shared packages
pnpm check                          # format, lint, type check
cargo test                          # Rust crates
```

- **휴대폰 앱:** `cd apps/mobile && bundle install && cd ios && bundle exec pod install`을 실행한 뒤 Xcode에서 실행하세요.
- **Mac 앱:** `apps/desktop/mac`에서 `xcodegen`을 실행한 뒤 `CouchShip.xcodeproj`를 여세요. `sh apps/desktop/mac/scripts/test-all.sh`로 Mac 쪽 테스트를 모두 돌릴 수 있어요. 코어와 플러그인은 `cargo`와 `node`만으로 빌드하고 테스트할 수 있고, Xcode가 필요한 건 Mac 앱뿐이에요.
- **서버:** `cd services/account && npm ci && sh scripts/selfcheck.sh`로 서버 테스트를 모두 돌려요.

네이티브 빌드는 자원을 많이 써서 메모리가 16GB 이상이면 훨씬 수월해요. 실제 기기, 푸시 알림, Apple 로그인에는 내 Apple 개발자 계정이 필요해요. 나머지는 모두 시뮬레이터에서 돌아가요.


## 로드맵

첫 버전은 iPhone과 Mac을 지원해요. 다음으로 Windows 앱을 계획하고 있어요.

**첫 버전에 들어 있는 것:** iPhone 앱(iPad에서도 쓸 수 있어요), Mac 앱, Claude Code 플러그인, 중계 서버와 계정 서비스, 연락처와 일 맡기기, 분신과 웹 대화, 관리 콘솔이 있는 셀프 호스팅 서버, 그리고 6개 언어(영어, 중국어 간체, 일본어, 한국어, 프랑스어, 스페인어).

| 상태 | 내용 |
|---|---|
| 계획 중 | Windows 앱. Rust 코어는 처음부터 Windows에서도 빌드되도록 만들고 있어요. Windows 앱은 Mac 앱 다음이에요. |
| 계획 중 | ‘나중에 알려 주기’, 결과 검수, 하루를 마칠 때 보는 요약 같은 후속 기능 |
| 미정 | Linux 앱, HarmonyOS, Apple Watch |
| 계획 없음 | Claude Code 이외의 코딩 AI |

아이디어가 있다면 [Discussions](https://github.com/OpenPeas/openpeas/discussions/categories/ideas)에 남겨 주세요.

## 자주 묻는 질문

<details>
<summary><strong>OpenPeas에 Claude 로그인 정보나 API 키가 필요한가요?</strong></summary>

아니요. OpenPeas는 Claude 로그인 정보나 API 키를 읽지도, 저장하지도, 다른 곳으로 보내지도 않아요. Claude Code는 그대로 내 컴퓨터에서 내 계정으로 실행되고, OpenPeas는 플러그인과 훅처럼 Anthropic이 문서로 공개한 인터페이스로만 연결해요. OpenPeas 계정은 Claude 계정과 별개예요. [보안 페이지에서 더 보기](https://openpeas.com/ko/security).
</details>

<details>
<summary><strong>OpenPeas 때문에 Mac이 느려지나요?</strong></summary>

아니요. Claude Code 창 23개를 열어 둔 채 OpenPeas를 메인 창 없이 메뉴 막대에만 두었을 때, OpenPeas 앱은 CPU 약 0%와 메모리 22MB, 백그라운드 서비스는 CPU 약 2.6%와 46MB를 써요. 메인 창을 열어 두면 앱이 약 78MB가 돼요. Claude Code 창마다 플러그인이 더하는 CPU는 약 0.05~0.1%예요. 활성 상태 보기에서 `couchship`을 검색하면 직접 확인할 수 있어요.
</details>

<details>
<summary><strong>OpenPeas의 매일 제안은 쓸수록 정확해지나요?</strong></summary>

네. OpenPeas의 매일 제안은 내가 제안을 어떻게 처리했는지 보고 배워요. Mac에는 지난 30일 동안 내가 탭한 버튼(**시작**, **했어요**, **나중에**, **무시**, **다시 알리지 않기**), 고른 이유, **Claude에게 알려 주기**에 쓴 말이 남아요. 다음에 제안을 만들 때 이 기록을 각각 어떻게 다룰지 정한 규칙과 함께 Claude에게 넘겨요. 했다고 표시했거나 나중에 할 일로 미룬 건 새 제안으로 다시 나오지 않고, 3일 연속 손대지 않은 제안은 뒤로 밀려요. **내용이 틀렸어요**를 고르면 Claude가 어디서 잘못 판단했는지 다시 살펴봐요. Claude는 **내 습관**도 최대 10줄까지 정리해 두고, 설정에서 지울 수 있어요. **이 제안이 만들어진 방법**에는 이번에 내 피드백을 몇 번 참고했는지 나와요. [피드백으로 어떻게 배우나요](https://openpeas.com/learn/make-claude-code-learn-from-feedback)(영어).
</details>

<details>
<summary><strong>OpenPeas가 제 코드를 볼 수 있나요?</strong></summary>

아니요. OpenPeas는 코드, 명령, 대화를 내 기기에서 암호화하고, OpenPeas 서버에는 그걸 열 키가 없어요. 예외는 두 가지예요. iPhone Dynamic Island와 잠금 화면에 나오는 짧은 문구(작업 이름, 무엇을 결정해야 하는지, 명령 앞부분)는 앱에서 끌 수 있어요. 음성으로 입력하면 녹음이 저희 서버를 거쳐 음성 인식 서비스 Soniox에서 글자로 바뀌어요. 웹에서 분신과 나누는 대화는 이와 별개로, 저희 서버가 읽을 수 있어요. [서버가 저장하는 것](#서버가-볼-수-있는-것과-볼-수-없는-것).
</details>

<details>
<summary><strong>OpenPeas는 공식 Remote Control과 무엇이 다른가요?</strong></summary>

Claude Code의 Remote Control은 Claude Code 세션 하나를 휴대폰이나 브라우저에서 이어서 쓰게 해 줘요. OpenPeas는 여러 창을 한꺼번에 다뤄요. 결정할 일은 모두 목록 하나에 모이고, 작업마다 어디까지 왔는지 보이며, 매일 다음에 할 일도 제안해요. 나를 대신해 사람을 맞이하는 분신과, 연락처끼리 일을 맡기는 기능도 있어요. Remote Control은 Anthropic이 공식으로 만들었고, 앱을 따로 설치할 필요가 없어요. [전체 비교](#다른-방법과-비교).
</details>

<details>
<summary><strong>휴대폰으로 Claude Code를 다루면 사용량이 더 드나요?</strong></summary>

아니요. OpenPeas에서 진행 상황을 보거나 버튼을 탭하는 데는 사용량이 전혀 들지 않아요. 휴대폰에서 창에 보내는 메시지는 컴퓨터에서 입력할 때와 똑같이 계산돼요. 내 사용량을 조금 쓰는 기능도 있어요. 매일 제안(기본으로 켜져 있고 끌 수 있어요), 창이 글로만 물어본 질문을 탭할 수 있는 카드로 바꾸는 일, 그리고 쓸 때에 한해 일 맡기기와 분신의 답장 쓰기예요. OpenPeas가 직접 AI 모델을 호출하는 건 음성을 글자로 바꿀 때뿐이에요.
</details>

<details>
<summary><strong>휴대폰으로 Claude Code를 쓰려면 컴퓨터를 계속 켜 둬야 하나요?</strong></summary>

네. Claude Code는 내 컴퓨터에서 실행되기 때문에, 컴퓨터가 잠자기에 들어가거나 꺼지면, 또는 덮개를 닫으면 멈춰요. 컴퓨터가 오프라인이면 OpenPeas가 휴대폰에 알려 줘요. 그동안 보낸 답은 컴퓨터가 다시 연결되면 전달되고, 만료된 건 절대 실행되지 않아요. 작업이 돌아가는 동안에는 덮개를 닫지 않는 한 OpenPeas가 Mac이 잠들지 않게 해요. 연락처와 대화하는 건 컴퓨터가 꺼져 있어도 돼요.
</details>

<details>
<summary><strong>OpenPeas는 Claude Code 데스크톱 앱에서도 되나요, 아니면 CLI에서만 되나요?</strong></summary>

둘 다 돼요. OpenPeas 플러그인은 Claude 데스크톱 앱이든 터미널이든, Mac에 있는 모든 Claude Code 창에 로드돼요. Claude Code 2.1.317 이상이 필요해요. OpenPeas를 설치하기 전부터 열려 있던 창은 한 번 다시 열어야 해요.
</details>

<details>
<summary><strong>휴대폰을 잃어버리면 다른 사람이 제 컴퓨터를 조종할 수 있나요?</strong></summary>

다른 휴대폰이나 Mac에서 잃어버린 휴대폰을 OpenPeas 계정에서 제거하세요. 그러면 다시는 내 컴퓨터에 연결할 수 없어요. 키는 휴대폰의 보안 저장소에 잠겨 있고, 제거한 기기는 바로 연결이 끊겨요.
</details>

<details>
<summary><strong>휴대폰에서 맡긴 작업의 권한은 어떻게 정해지나요?</strong></summary>

Claude Code 공식 방식과 같아요. OpenPeas의 모드는 공식 모드인 Auto, Manual, Accept edits, Plan, Bypass permissions 그대로이고, 기본으로 지난번에 고른 모드를 쓰며, 시작한 뒤에도 언제든 바꿀 수 있어요. OpenPeas는 스스로 어떤 명령도 거부하지 않고 제한을 따로 더하지도 않아요. 나에게 물어야 하는 일은 휴대폰으로 보내 물어요. [권한 모드](#권한-모드).
</details>

<details>
<summary><strong>OpenPeas는 오픈 소스인가요? 라이선스는요?</strong></summary>

네, OpenPeas는 완전한 오픈 소스예요. 휴대폰 앱, Mac 앱, 플러그인, 서버가 모두 이 저장소에 있어요. 서버(푸시 중계 포함)는 AGPL-3.0, 앱과 플러그인은 Apache-2.0이에요.
</details>

<details>
<summary><strong>OpenPeas는 유료인가요?</strong></summary>

무료이고, 코드는 오픈 소스예요.
</details>

더 많은 질문: [웹사이트의 자주 묻는 질문](https://openpeas.com/ko/faq).

## 기여하기

버그 신고와 아이디어는 언제든 환영해요. 코드 풀 리퀘스트는 받지 않아요. 그 이유와 대신 도울 수 있는 일은 [CONTRIBUTING.md](CONTRIBUTING.md)(영어)에 있어요. 궁금한 점은 [Discussions](https://github.com/OpenPeas/openpeas/discussions)에 물어봐 주세요. [행동 강령](CODE_OF_CONDUCT.md)(영어)을 지켜 주세요.

## 라이선스, 감사의 말, 고지

**라이선스.** 서버와 푸시 중계: [AGPL-3.0](services/LICENSE). 휴대폰 앱, Mac 앱, 플러그인: [Apache-2.0](LICENSE).

**감사의 말.** OpenPeas는 여러 오픈 소스 프로젝트 위에서 만들어졌어요. React Native, Tokio, Serde, RustCrypto 크레이트, rusqlite와 SQLite, rumqttc, rustls, Fastify, PostgreSQL, Eclipse Mosquitto, noble-curves, Sparkle 등이에요. 전체 목록과 각각의 라이선스는 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)에 있어요.

**고지.** OpenPeas는 독립 제품이에요. Anthropic이 만들지 않았고, Anthropic의 보증이나 후원도 받지 않았어요. Claude와 Claude Code는 Anthropic의 상표예요. Apple과 Apple 로고는 미국과 기타 국가에서 등록된 Apple Inc.의 상표이고, App Store는 Apple Inc.의 서비스 마크예요.

<sub>이 README는 2026년 12월 17일에 마지막으로 업데이트했어요.</sub>
