"""Builds apps/desktop/mac/strings/people.py from the phone's locale files (same words, six languages)
plus the Mac-only rows (EXTRA)."""
import json, re, pathlib, sys
ROOT = pathlib.Path(sys.argv[1])
LOC = ROOT / "apps/mobile/src/i18n/locales"
LANGS = [("en", "en"), ("zh-CN", "zh-Hans"), ("ja", "ja"), ("ko", "ko"), ("fr", "fr"), ("es", "es")]
data = {l: json.load(open(LOC / f"{l}.json")) for l, _ in LANGS}
SECTIONS = ["contacts", "newFriends", "contactChat", "contactProfile", "contactAdd", "myCode", "blocked", "deviceJoin",
            # Adding people to a task and @-mentions: the sections the phone's task people menu, @ handling and cards use
            "task.people",
            # Hand-off, taking over, checking and the home page cards: whole sections
            "ask", "home.ask"]
# The phone writes a count's English as key_one / key_other (i18next); the Mac takes the _other form
# for the plain row (as the rest of the Mac's counted words outside plurals.py).
PLURAL_OTHER = ("ask", "home.ask")
# A few lines the task cards need, in the phone's ask section; taken out singly with a tp. prefix so they do not clash with the whole sections brought over
PICK = ["ask.to", "ask.toYou", "ask.goCheck", "ask.gotIt", "ask.swap", "ask.notTaken", "ask.stopped", "ask.noReason",
        "ask.theySaid", "ask.writtenWait", "ask.changedWait", "ask.sendTo", "ask.edit", "ask.writtenFrom",
        "ask.writtenFromSaid", "ask.addContact", "ask.notSaved", "ask.goSee", "ask.goAnswer", "ask.goReply", "ask.youTook",
        "ask.youTookPart", "ask.youCancelled", "ask.sentWait", "ask.doing", "ask.deliveredWait", "ask.est", "ask.retry", "ask.howDone", "ask.nItems", "ask.someone",
        # The grey line in a conversation when the clone tier is switched (the phone's people/tierLog.ts)
        "clone.movedOn", "clone.movedOnWork", "clone.movedMe", "clone.movedReceive", "clone.movedWork",
        "clone.tierMeNote", "clone.tierReceiveNote", "clone.tierWorkNote"]
PH = re.compile(r"\{\{(\w+)\}\}")

def get(d, path):
    for p in path.split("."):
        if not isinstance(d, dict) or p not in d:
            return None
        d = d[p]
    return d

def walk(d, pre=""):
    for k, v in d.items():
        if isinstance(v, str):
            yield pre + k
        elif isinstance(v, dict):
            yield from walk(v, pre + k + ".")

rows = []
ARGS = {}
WANT = [(sec, f"{sec}.{k}") for sec in SECTIONS for k in walk(get(data["zh-CN"], sec))] + [(None, k) for k in PICK]
for sec, full in WANT:
    zh = get(data["zh-CN"], full)
    order = []
    for m in PH.findall(zh):
        if m not in order:
            order.append(m)
    vals = []
    ok = True
    for l, _ in LANGS:
        v = get(data[l], full)
        if not isinstance(v, str) and sec in PLURAL_OTHER:
            v = get(data[l], full + "_other")
        if not isinstance(v, str):
            ok = False
            break
        if sorted(set(PH.findall(v))) != sorted(order):
            ok = False
            break
        # A blank said twice ({{name}} … {{name}}) takes its place by number too.
        if len(order) > 1 or len(PH.findall(v)) > len(set(PH.findall(v))):
            v = PH.sub(lambda m: f"%{order.index(m.group(1)) + 1}$@", v)
        else:
            v = PH.sub("%@", v)
        vals.append(v.replace("CouchShip", "OpenPeas"))
    if not ok:
        print("skip", full, file=sys.stderr)
        continue
    key = ("p." if sec else "p.tp.") + full + ("" if not order else " " + " ".join("%@" for _ in order))
    rows.append((key, *vals))
    if sec:
        ARGS[full] = order

EXTRA = [
    # Right-click a contact row, "Delete chat": the confirm card (the phone's swipe-left Delete)
    ("p.mac.deleteChatTitle %@", "Delete your chat with %@?", "删除和%@的聊天？", "%@さんとのチャットを削除しますか？", "%@님과의 채팅을 삭제할까요?", "Supprimer la discussion avec %@ ?", "¿Eliminar el chat con %@?"),  # zh-ok: translation table row
    ("p.mac.deleteChatBody %@", "The messages are cleared from this computer. %@ stays your contact, and this row comes back when either of you writes.", "聊天记录会从这台电脑上清掉。%@还是你的联系人，你们谁再说话，这一行就回来。", "このパソコンからメッセージが消えます。%@さんは連絡先のままで、どちらかが話すとこの行は戻ります。", "이 컴퓨터에서 메시지가 지워져요. %@님은 연락처로 남고, 둘 중 누가 다시 말하면 이 줄이 돌아와요.", "Les messages sont effacés de cet ordinateur. %@ reste votre contact, et cette ligne revient dès que l’un de vous écrit.", "Los mensajes se borran de esta computadora. %@ sigue siendo tu contacto y esta fila vuelve cuando alguno de los dos escriba."),  # zh-ok: translation table row
    ("p.mac.loadOlder", "Show earlier", "看更早的", "もっと前を見る", "이전 대화 보기", "Voir plus ancien", "Ver anteriores"),  # zh-ok: translation table row
    ("p.mac.wakeBody", "When someone looks for you, it greets them first.", "有人找你时，它先替你招呼。", "誰かがあなたを訪ねてきたら、まず分身が応対します。", "누가 나를 찾으면 분신이 먼저 맞이해요.", "Quand quelqu’un vous cherche, il l’accueille d’abord.", "Cuando alguien te busca, te recibe primero."),  # zh-ok: translation table row
    ("p.mac.wake", "Wake", "唤醒", "起こす", "깨우기", "Réveiller", "Despertar"),  # zh-ok: translation table row
    ("p.mac.goName", "Set my name", "去起名字", "名前を決める", "이름 정하기", "Choisir mon nom", "Poner mi nombre"),  # zh-ok: translation table row
    ("p.mac.cancel", "Cancel", "取消", "キャンセル", "취소", "Annuler", "Cancelar"),  # zh-ok: translation table row
    ("p.mac.termsURL", "https://openpeas.com/legal/terms", "https://openpeas.com/zh/legal/terms", "https://openpeas.com/ja/legal/terms", "https://openpeas.com/ko/legal/terms", "https://openpeas.com/fr/legal/terms", "https://openpeas.com/es/legal/terms"),
    ("p.mac.joinAgain", "Ask again", "再要一次", "もう一度頼む", "다시 요청", "Redemander", "Pedir de nuevo"),  # zh-ok: translation table row
    ("p.mac.rail", "Contacts", "联系人", "連絡先", "연락처", "Contacts", "Contactos"),  # zh-ok: translation table row
    ("p.mac.pickFile", "Picture or file…", "图片或文件…", "画像またはファイル…", "사진 또는 파일…", "Image ou fichier…", "Imagen o archivo…"),  # zh-ok: translation table row
    ("p.mac.entrust", "Hand over a task…", "托付一件事…", "仕事を任せる…", "일 맡기기…", "Confier une tâche…", "Encargar una tarea…"),  # zh-ok: translation table row
    ("p.mac.saveAs", "Save to…", "存到…", "保存先…", "저장 위치…", "Enregistrer dans…", "Guardar en…"),  # zh-ok: translation table row
    ("p.mac.showInFinder", "Show in Finder", "在访达里显示", "Finder に表示", "Finder에서 보기", "Afficher dans le Finder", "Mostrar en Finder"),  # zh-ok: translation table row
    ("p.mac.noPhoneTitle", "Connect your phone to talk with people here", "连上手机，就能在这里和人说话", "スマホをつなぐと、ここで人と話せます", "휴대폰을 연결하면 여기서 사람들과 대화할 수 있어요", "Connectez votre téléphone pour parler aux gens ici", "Conecta tu teléfono para hablar con la gente aquí"),  # zh-ok: translation table row
    ("p.mac.noPhone1", "You sign in to your account on your phone.", "你的账号在手机上登录。", "アカウントにはスマホでログインします。", "계정은 휴대폰에서 로그인해요.", "Vous vous connectez à votre compte sur votre téléphone.", "Inicias sesión en tu cuenta desde el teléfono."),  # zh-ok: translation table row
    ("p.mac.noPhone2", "Once connected, you can read and answer your contacts here too.", "连上以后，联系人和聊天在电脑上也能看、能回。", "つなぐと、連絡先やチャットをパソコンでも見て返信できます。", "연결하면 연락처와 대화를 컴퓨터에서도 보고 답할 수 있어요.", "Une fois connecté, vous pouvez aussi lire et répondre ici.", "Una vez conectado, también puedes leer y responder aquí."),  # zh-ok: translation table row
    ("p.mac.connect", "Connect phone", "连上手机", "スマホをつなぐ", "휴대폰 연결", "Connecter le téléphone", "Conectar teléfono"),  # zh-ok: translation table row
    ("p.mac.fetching", "Getting your contacts and chats from your phone. Opening OpenPeas on your phone makes it faster.", "正在从你的手机拿联系人和聊天记录，打开手机上的 OpenPeas 会快一点。", "スマホから連絡先とチャットを取り込んでいます。スマホで OpenPeas を開くと早くなります。", "휴대폰에서 연락처와 대화를 가져오는 중이에요. 휴대폰에서 OpenPeas를 열면 더 빨라요.", "Récupération de vos contacts et discussions depuis votre téléphone. Ouvrir OpenPeas sur le téléphone accélère.", "Trayendo tus contactos y chats desde el teléfono. Abrir OpenPeas en el teléfono lo acelera."),  # zh-ok: translation table row
    ("p.mac.nameFirst", "Give yourself a name first so people know it’s you.", "先给自己起个名字，别人才认得你。", "まず名前を決めると、相手にあなただとわかります。", "먼저 이름을 정해야 상대가 알아봐요.", "Choisissez d’abord un nom pour qu’on vous reconnaisse.", "Ponte un nombre primero para que te reconozcan."),  # zh-ok: translation table row
    ("p.mac.terms", "The user agreement changed. Take a look to keep going.", "用户协议改了，看一眼再接着用。", "利用規約が変わりました。確認してから続けてください。", "이용약관이 바뀌었어요. 확인하고 계속 쓰세요.", "Les conditions d’utilisation ont changé. Jetez un œil pour continuer.", "Las condiciones de uso cambiaron. Échales un vistazo para seguir."),  # zh-ok: translation table row
    ("p.mac.termsLook", "Take a look", "看一看", "見てみる", "보기", "Voir", "Ver"),  # zh-ok: translation table row
    ("p.mac.termsAgree", "Agree", "同意", "同意する", "동의", "Accepter", "Aceptar"),  # zh-ok: translation table row
    ("p.mac.older", "Older messages are still coming from your phone", "更早的还在从手机拿过来", "それより前の分はスマホから取り込み中です", "이전 대화는 아직 휴대폰에서 가져오는 중이에요", "Les messages plus anciens arrivent encore du téléphone", "Los mensajes anteriores aún llegan del teléfono"),  # zh-ok: translation table row
    ("p.mac.expired", "This file has expired", "这个文件已经过期了", "このファイルは期限切れです", "이 파일은 기간이 지났어요", "Ce fichier a expiré", 'Este archivo venció'),  # zh-ok: translation table row
    ("p.mac.cloneOffline %@", "Your clone is offline, so %@ reaches you directly. Put your clone online in Settings to choose here.", "你的分身离线，%@找你就是找你本人。到设置里让分身在线，这里才能选。", "分身がオフラインなので、%@ からの連絡はあなたに直接届きます。設定で分身をオンラインにすると選べます。", "분신이 오프라인이라 %@ 님이 찾으면 바로 나에게 와요. 설정에서 분신을 온라인으로 하면 여기서 고를 수 있어요.", "Votre clone est hors ligne : %@ vous joint directement. Mettez-le en ligne dans les réglages pour choisir ici.", 'Tu clon está desconectado, así que %@ te contacta a ti. Ponlo en línea en Configuración para elegir aquí.'),  # zh-ok: translation table row
    ("p.mac.goTalk %@", "Talk with %@", "去和%@说话", "%@ と話す", "%@ 님과 대화하기", "Parler avec %@", "Hablar con %@"),  # zh-ok: translation table row
    ("p.mac.openTask", "Open this task", "打开这个任务", "このタスクを開く", "이 작업 열기", "Ouvrir cette tâche", "Abrir esta tarea"),  # zh-ok: translation table row
    ("p.mac.myCode", "My code", "我的码", "マイコード", "내 코드", "Mon code", "Mi código"),  # zh-ok: translation table row
    ("p.mac.blocked", "Blocked", "黑名单", "ブロック中", "차단 목록", "Bloqués", "Bloqueados"),  # zh-ok: translation table row
    ("p.mac.reply", "Reply", "回复", "返信", "답장", "Répondre", "Responder"),  # zh-ok: translation table row
    ("p.mac.notifyNote", "Shows a notification when something needs you or someone messages you. When off, your phone still gets them.", "有事等你决定、有人给你发消息时弹一条系统通知。关着时手机照常推送。", "決めることがあるときや誰かからメッセージが来たときに通知します。オフのときはスマホに届きます。", "결정할 일이 있거나 누가 메시지를 보내면 알림을 띄워요. 끄면 휴대폰으로 알림이 가요.", "Affiche une notification quand une décision vous attend ou qu’on vous écrit. Désactivé, votre téléphone les reçoit.", "Muestra un aviso cuando algo te espera o alguien te escribe. Apagado, te llegan al teléfono."),  # zh-ok: translation table row
    ("p.mac.autoRow", "Auto-approve", "自动放行", "自動許可", "자동 허용", "Autorisation automatique", "Permitir automáticamente"),  # zh-ok: translation table row
    ("p.mac.blockedNone", "No one is blocked", "没有拉黑的人", "ブロック中の人はいません", "차단한 사람이 없어요", "Personne n’est bloqué", "No hay nadie bloqueado"),  # zh-ok: translation table row
    ("p.mac.copied", "Copied", "拷贝好了", "コピーしました", "복사했어요", "Copié", "Copiado"),  # zh-ok: translation table row
    # Hand-off, taking over and checking: lines only the computer has (the phone uses the existing answer-a-question card; the computer follows it).
    ("p.mac.nthQuestion %@ %@", "Question %1$@ of %2$@", "第 %1$@ 个问题，共 %2$@ 个", "質問 %1$@／%2$@", "질문 %1$@/%2$@", "Question %1$@ sur %2$@", "Pregunta %1$@ de %2$@"),  # zh-ok: translation table row
    ("p.mac.canPickSeveral", "You can pick more than one", "可以选几个", "複数選べます", "여러 개 고를 수 있어요", "Plusieurs choix possibles", "Puedes elegir varias"),  # zh-ok: translation table row
    ("p.mac.leftToAnswer %@", "%@ left to answer", "还差 %@ 个没答", "あと %@ 問", "%@개 남았어요", "Encore %@ à répondre", "Faltan %@ por responder"),  # zh-ok: translation table row
    ("p.mac.sendAnswers", "Send answers", "发出回答", "回答を送る", "답 보내기", "Envoyer les réponses", "Enviar respuestas"),  # zh-ok: translation table row
    ("p.mac.decideOther", "To choose another way, decide on your phone.", "想换别的做法，到手机上定。", "別のやり方にするなら、スマホで決めてください。", "다른 방법으로 하려면 휴대폰에서 정하세요.", "Pour choisir une autre façon, décidez sur votre téléphone.", "Para elegir otra forma, decídelo en el teléfono."),  # zh-ok: translation table row
    # The taking-over side: pick a folder, and say why when work did not start.
    ("p.mac.take.pickFolder", "Choose a folder…", "选一个文件夹…", "フォルダを選ぶ…", "폴더 선택…", "Choisir un dossier…", "Elegir una carpeta…"),  # zh-ok: translation table row
    ("p.mac.take.pickFolderGo", "Start here", "在这里开工", "ここで始める", "여기서 시작", "Commencer ici", "Empezar aquí"),  # zh-ok: translation table row
    ("p.mac.take.pickFolderNote", "Pick a folder and your clone starts work in it. You can make a new one too.", "选一个文件夹，你的分身就在里面开工。也可以新建一个。", "フォルダを選ぶと、分身がそこで作業を始めます。新しく作ることもできます。", "폴더를 고르면 분신이 그 안에서 일을 시작해요. 새로 만들어도 돼요.", "Choisissez un dossier : votre clone y commencera le travail. Vous pouvez aussi en créer un.", "Elige una carpeta y tu clon empezará a trabajar en ella. También puedes crear una."),  # zh-ok: translation table row
    ("p.mac.take.pickFirst", "Pick a project first", "先选一个项目", "先にプロジェクトを選んでください", "먼저 프로젝트를 고르세요", "Choisissez d’abord un projet", "Elige primero un proyecto"),  # zh-ok: translation table row
    ("p.mac.take.tryAgain", "Try again", "再试一次", "もう一度", "다시 시도", "Réessayer", "Reintentar"),  # zh-ok: translation table row
    ("p.mac.take.thisFolder", "this folder", "这个文件夹", "このフォルダ", "이 폴더", "ce dossier", "esta carpeta"),  # zh-ok: translation table row
    ("p.mac.take.failTrust %@", "Not started: “%@” isn’t trusted in Claude Code yet", "没开工：「%@」还没在 Claude Code 里点过信任", "未開始：「%@」はまだ Claude Code で信頼されていません", "시작 못 함: 「%@」 폴더를 아직 Claude Code에서 신뢰하지 않았어요", "Pas commencé : « %@ » n’est pas encore approuvé dans Claude Code", 'Sin empezar: “%@” aún no es de confianza en Claude Code'),  # zh-ok: translation table row
    ("p.mac.take.failTrustBody", "Click “Open it in Terminal”. Claude Code asks whether you trust this folder. Trust it, then come back and click “Try again”.", "点「在终端里打开它」，Claude Code 会问你信不信任这个文件夹，选信任，再回来点「再试一次」。", "「ターミナルで開く」を押すと、Claude Code がこのフォルダを信頼するか聞きます。信頼してから戻って「もう一度」を押してください。", "「터미널에서 열기」를 누르면 Claude Code가 이 폴더를 신뢰할지 물어요. 신뢰한 뒤 돌아와 「다시 시도」를 누르세요.", "Cliquez sur « Ouvrir dans Terminal ». Claude Code vous demande si vous faites confiance à ce dossier : acceptez, puis revenez et cliquez sur « Réessayer ».", 'Haz clic en “Abrir en Terminal”. Claude Code te preguntará si confías en esta carpeta: acepta, vuelve y haz clic en “Reintentar”.'),  # zh-ok: translation table row
    ("p.mac.take.openTerminal", "Open it in Terminal", "在终端里打开它", "ターミナルで開く", "터미널에서 열기", "Ouvrir dans Terminal", "Abrir en Terminal"),  # zh-ok: translation table row
    ("p.mac.take.failAccess %@", "Not started: macOS won’t let OpenPeas open “%@”", "没开工：系统不让 OpenPeas 打开「%@」", "未開始：macOS が OpenPeas に「%@」を開かせません", "시작 못 함: macOS가 OpenPeas의 「%@」 접근을 막았어요", "Pas commencé : macOS empêche OpenPeas d’ouvrir « %@ »", 'Sin empezar: macOS no deja que OpenPeas abra “%@”'),  # zh-ok: translation table row
    ("p.mac.take.failAccessBody", "Go to System Settings › Privacy & Security › Files and Folders and turn on OpenPeas (Full Disk Access works too), then come back and click “Try again”.", "去「系统设置 › 隐私与安全性 › 文件和文件夹」，把 OpenPeas 下面的开关打开（在「完全磁盘访问权限」里打开也行），再回来点「再试一次」。", "「システム設定 › プライバシーとセキュリティ › ファイルとフォルダ」で OpenPeas をオンにして（「フルディスクアクセス」でも可）、戻って「もう一度」を押してください。", "「시스템 설정 › 개인정보 보호 및 보안 › 파일 및 폴더」에서 OpenPeas를 켜고(「전체 디스크 접근 권한」에서 켜도 돼요) 돌아와 「다시 시도」를 누르세요.", "Allez dans Réglages Système › Confidentialité et sécurité › Fichiers et dossiers et activez OpenPeas (l’accès complet au disque marche aussi), puis revenez et cliquez sur « Réessayer ».", 'Ve a Configuración del Sistema › Privacidad y seguridad › Archivos y carpetas y activa OpenPeas (también sirve Acceso total al disco); luego vuelve y haz clic en “Reintentar”.'),  # zh-ok: translation table row
    ("p.mac.take.openPrivacy", "Open System Settings", "打开系统设置", "システム設定を開く", "시스템 설정 열기", "Ouvrir Réglages Système", 'Abrir Configuración del Sistema'),  # zh-ok: translation table row
    ("p.mac.take.failWrite %@", "Not started: can’t write in “%@”", "没开工：「%@」里写不进东西", "未開始：「%@」に書き込めません", "시작 못 함: 「%@」에 쓸 수 없어요", "Pas commencé : impossible d’écrire dans « %@ »", 'Sin empezar: no se puede escribir en “%@”'),  # zh-ok: translation table row
    ("p.mac.take.failWriteBody", "The folder may be read-only, or the disk may be full. Free up space or fix its permissions, then click “Try again”.", "可能这个文件夹只能看不能改，或者磁盘满了。腾出地方或改好权限，再点「再试一次」。", "このフォルダが読み取り専用か、ディスクがいっぱいかもしれません。空きを作るか権限を直してから「もう一度」を押してください。", "이 폴더가 읽기 전용이거나 디스크가 가득 찼을 수 있어요. 공간을 비우거나 권한을 고친 뒤 「다시 시도」를 누르세요.", "Le dossier est peut-être en lecture seule, ou le disque est plein. Libérez de l’espace ou corrigez ses autorisations, puis cliquez sur « Réessayer ».", 'Puede que la carpeta sea de solo lectura o que el disco esté lleno. Libera espacio o corrige sus permisos y haz clic en “Reintentar”.'),  # zh-ok: translation table row
    ("p.mac.take.failQuiet", "Not started: Claude Code didn’t respond", "没开工：Claude Code 一直没回应", "未開始：Claude Code から応答がありません", "시작 못 함: Claude Code가 응답하지 않았어요", "Pas commencé : Claude Code n’a pas répondu", "Sin empezar: Claude Code no respondió"),  # zh-ok: translation table row
    ("p.mac.take.failQuietBody", "Your computer may be busy, or Claude Code may need an update. Click “Try again” in a moment.", "电脑可能太忙，或者 Claude Code 要更新。过一会儿点「再试一次」。", "パソコンが混んでいるか、Claude Code の更新が必要かもしれません。少ししてから「もう一度」を押してください。", "컴퓨터가 바쁘거나 Claude Code를 업데이트해야 할 수 있어요. 잠시 뒤 「다시 시도」를 누르세요.", "L’ordinateur est peut-être occupé, ou Claude Code doit être mis à jour. Cliquez sur « Réessayer » dans un instant.", 'Puede que la computadora esté ocupado o que Claude Code necesite actualizarse. Haz clic en “Reintentar” en un momento.'),  # zh-ok: translation table row
    ("p.mac.take.failGone %@", "Not started: “%@” can’t be found", "没开工：找不到「%@」了", "未開始：「%@」が見つかりません", "시작 못 함: 「%@」 폴더를 찾을 수 없어요", "Pas commencé : « %@ » est introuvable", 'Sin empezar: no se encuentra “%@”'),  # zh-ok: translation table row
    ("p.mac.take.failGoneBody", "The folder may have been moved or deleted. Put it back, then click “Try again”.", "这个文件夹可能挪走或删了。放回原处，再点「再试一次」。", "フォルダが移動か削除されたかもしれません。元に戻してから「もう一度」を押してください。", "폴더가 옮겨졌거나 삭제됐을 수 있어요. 원래 자리에 두고 「다시 시도」를 누르세요.", "Le dossier a peut-être été déplacé ou supprimé. Remettez-le en place, puis cliquez sur « Réessayer ».", 'Puede que la carpeta se haya movido o borrado. Vuelve a ponerla en su lugar y haz clic en “Reintentar”.'),  # zh-ok: translation table row
    ("p.mac.take.failOther", "Not started: it couldn’t start on this computer", "没开工：电脑上没开起来", "未開始：このパソコンで始められませんでした", "시작 못 함: 이 컴퓨터에서 시작하지 못했어요", "Pas commencé : impossible de démarrer sur cet ordinateur", 'Sin empezar: no se pudo iniciar en esta computadora'),  # zh-ok: translation table row
    ("p.mac.take.failOtherBody", "Click “Try again”. If it still doesn’t start, quit OpenPeas, open it again and retry.", "点「再试一次」。还不行，退出 OpenPeas 重新打开再试。", "「もう一度」を押してください。だめなら OpenPeas を終了して開き直してから試してください。", "「다시 시도」를 누르세요. 그래도 안 되면 OpenPeas를 종료했다가 다시 열고 시도하세요.", "Cliquez sur « Réessayer ». Si ça ne démarre toujours pas, quittez OpenPeas, rouvrez-le et réessayez.", 'Haz clic en “Reintentar”. Si sigue sin empezar, cierra OpenPeas, ábrelo de nuevo y vuelve a intentarlo.'),  # zh-ok: translation table row
]

out = ["# Contacts on the Mac. Rows starting with p.* are generated from the same-named sections of the phone's apps/mobile/src/i18n/locales,",
       "# word for word (the phone's wording is reused); p.mac.* rows exist only on the Mac.",
       "# If the phone's wording changes, regenerate with: python3 apps/desktop/mac/scripts/people_strings.py .",
       "# Each row: key, then en, zh-Hans, ja, ko, fr, es.",
       "ROWS = ["]
for r in rows + EXTRA:
    out.append("    (" + ", ".join(json.dumps(x, ensure_ascii=False) for x in r) + "),")
out.append("]")
(ROOT / "apps/desktop/mac/strings/people.py").write_text("\n".join(out) + "\n")
# The phone names its words' blanks ({{name}}, {{n}}); the Mac's rows take them by place. The order of
# each of the matters' rows, for PeopleAskModel's `T` (generated with the table, never by hand).
sw = ["// Generated by apps/desktop/mac/scripts/people_strings.py with strings/people.py. Do not edit.",
      "// The blanks of each Hand off / Home row in the order its %@ take them (the phone names them).",
      "",
      "enum PeopleArgs {",
      "    static let order: [String: [String]] = ["]
for k in sorted(ARGS):
    if ARGS[k]:
        sw.append(f'        "{k}": [' + ", ".join(f'"{x}"' for x in ARGS[k]) + "],")
sw += ["    ]", "    static let keys: Set<String> = ["]
for k in sorted(ARGS):
    sw.append(f'        "{k}",')
sw += ["    ]", "}", ""]
(ROOT / "apps/desktop/mac/CouchShip/PeopleArgs.swift").write_text("\n".join(sw))
print(len(rows), "from the phone,", len(EXTRA), "Mac only")
