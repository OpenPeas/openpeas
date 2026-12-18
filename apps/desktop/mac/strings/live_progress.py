# “Working” says what each step is doing and the answer appears as it is written (phone and Mac together):
# the computer reports what it is doing within a request right now (thinking, writing the answer, writing a tool call) and the first line follows it; the second line says the file being changed and what was done this round;
# right after a message goes out, before the window has started moving, the second line says at once which step it has reached (before, grey text only appeared after 20 seconds). Same wording as the phone’s proc.beat*, proc.tool*, detail.earlyNow*, detail.nowSum.
# Each row: key, then en, zh-Hans, ja, ko, fr, es.
ROWS = [
    ('beat.thinkingLive %@', 'Working · thinking · %@', '运行中 · 在想 · %@', '実行中 · 考え中 · %@', '실행 중 · 생각 중 · %@', 'En cours · réflexion · %@', 'En curso · pensando · %@'),
    ('beat.writing %@', 'Working · writing · %@', '运行中 · 在写回答 · %@', '実行中 · 返事を書いています · %@', '실행 중 · 답을 쓰는 중 · %@', 'En cours · rédaction · %@', 'En curso · escribiendo · %@'),
    ('beat.tool %@ %@', 'Working · %@ · %@', '运行中 · %@ · %@', '実行中 · %@ · %@', '실행 중 · %@ · %@', 'En cours · %@ · %@', 'En curso · %@ · %@'),
    ('tool.run', 'command', '跑命令', 'コマンド', '명령', 'commande', 'comando'),
    ('tool.edit', 'editing a file', '改文件', 'ファイルを変更', '파일 수정', 'modification d’un fichier', 'editando un archivo'),
    ('tool.read', 'reading a file', '看文件', 'ファイルを確認', '파일 확인', 'lecture d’un fichier', 'leyendo un archivo'),
    ('tool.search', 'searching', '查找', '検索', '검색', 'recherche', 'buscando'),
    ('tool.agent', 'sending a helper', '派帮手', '手伝いを出す', '도우미 보내기', 'envoi d’un assistant', 'enviando un ayudante'),
    ('tool.web', 'looking up the web', '查网页', 'ウェブを調べる', '웹 찾기', 'recherche sur le web', 'buscando en la web'),
    ('tool.ask', 'about to ask you', '准备问你', '質問の準備', '질문 준비', 'question en préparation', 'preparando una pregunta'),
    ('tool.other', 'using a tool', '用工具', 'ツールを使用', '도구 사용', 'utilisation d’un outil', 'usando una herramienta'),
    ('now.sum %@', 'This round: %@', '这一轮%@', '今回：%@', '이번 차례: %@', 'Ce tour : %@', 'En esta ronda: %@'),
    ('earlyNow.send', 'Sending to the computer', '正在送到电脑', 'コンピュータへ送っています', '컴퓨터로 보내는 중', 'Envoi vers l’ordinateur', 'Enviando a la computadora'),
    ('earlyNow.open', 'The computer got it, opening a window', '电脑收到了，正在开窗口', 'コンピュータが受け取りました。ウィンドウを開いています', '컴퓨터가 받았고 창을 여는 중', 'L’ordinateur l’a reçu, ouverture d’une fenêtre', 'La computadora lo recibió; abriendo una ventana'),
    ('earlyNow.wake', 'The computer got it, waking the window', '电脑收到了，正在叫醒窗口', 'コンピュータが受け取りました。ウィンドウを起こしています', '컴퓨터가 받았고 창을 깨우는 중', 'L’ordinateur l’a reçu, réveil de la fenêtre', 'La computadora lo recibió; despertando la ventana'),
    ('earlyNow.hand', 'The computer got it, passing it to the window', '电脑收到了，正在交进窗口', 'コンピュータが受け取りました。ウィンドウに渡しています', '컴퓨터가 받았고 창에 넘기는 중', 'L’ordinateur l’a reçu, transmission à la fenêtre', 'La computadora lo recibió; pasándolo a la ventana'),
    ('earlyNow.start', 'The window got it, getting ready', '窗口收到了，正在准备', 'ウィンドウが受け取りました。準備しています', '창이 받았고 준비하는 중', 'La fenêtre l’a reçu, préparation', 'La ventana lo recibió; preparándose'),
]
