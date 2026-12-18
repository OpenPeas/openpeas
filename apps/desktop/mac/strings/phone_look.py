"""The phone's look on the Mac. Where the phone says the same
thing, its words (apps/mobile/src/i18n/locales); 「那台电脑」「手机上」 become 「这台电脑」「这里」.

Keys follow build.py's columns: en, zh-Hans, ja, ko, fr, es."""

ROWS = [
    # When something was: never for how long it waited or worked. 「day.format」 is a date pattern.
    ('time.started %@', 'Started %@', '%@ 开始', '%@ 開始', '%@ 시작', 'Début %@', 'Inicio %@'),
    ('day.format', 'MMM d', 'M 月 d 日', 'M月d日', 'M월 d일', 'd MMM', 'd MMM'),
    ('tasks.atDone %@', 'Done %@', '%@ 改好', '%@ に完成', '%@ 완료', 'Terminé %@', 'Listo %@'),
    ('tasks.atMerged %@', 'Merged %@', '%@ 合并', '%@ にマージ', '%@ 병합', 'Fusionné %@', 'Fusionado %@'),
    ('tasks.atReleased %@', 'Published %@', '%@ 发布', '%@ に公開', '%@ 공개', 'Publié %@', 'Publicado %@'),
    # What it waits for, in orange.
    ('wait.allow', 'Needs input · approve', '需要你 · 允许', '入力待ち · 許可', '입력 필요 · 허용', 'Action requise · autoriser', 'Requiere acción · permitir'),
    ('wait.reply', 'Needs input · reply', '需要你 · 回话', '入力待ち · 返信', '입력 필요 · 답장', 'Action requise · répondre', 'Requiere acción · responder'),
    ('inWindow.cantNoPlugin', 'OpenPeas isn’t in that window right now, so this can only be answered there.', 'OpenPeas 现在不在那个窗口里，这一问只能去窗口里答。', 'OpenPeas は今そのウィンドウにいないので、この質問はそのウィンドウでしか答えられません。', '지금 그 창에는 OpenPeas가 없어서 이 질문은 그 창에서만 답할 수 있습니다.', 'OpenPeas n’est pas dans cette fenêtre en ce moment : il faut répondre dans la fenêtre.', 'OpenPeas no está en esa ventana ahora mismo; esta pregunta solo se puede responder allí.'),
    ('inWindow.cantNotHere', 'This question didn’t come through OpenPeas, so it can’t be shown here. Answer it in that window.', '这一问没经过 OpenPeas，这里看不到它问什么，要在那个窗口里答。', 'この質問は OpenPeas を通っていないので、ここでは内容を見られません。そのウィンドウで答えてください。', '이 질문은 OpenPeas를 거치지 않아 여기서 내용을 볼 수 없습니다. 그 창에서 답하세요.', 'Cette question n’est pas passée par OpenPeas : impossible de l’afficher ici. Répondez-y dans cette fenêtre.', 'Esta pregunta no pasó por OpenPeas y aquí no se puede mostrar. Respóndela en esa ventana.'),
    # The small label: what a command does to things.
    ('impact.read', 'Read only', '只看不改', '見るだけ', '보기만 함', 'Lecture seule', 'Solo lectura'),
    ('impact.local', 'Changes local files', '改本机文件', '手元のファイルを変更', '이 컴퓨터 파일 변경', 'Modifie des fichiers locaux', 'Cambia archivos locales'),
    ('impact.remote', 'Goes online', '会发到网上', 'ネットに送信', '인터넷으로 전송', 'Envoyé en ligne', 'Se envía a internet'),
    ('impact.delete', 'Deletes things', '会删东西', '削除あり', '삭제함', 'Supprime des choses', 'Borra cosas'),
    ('impact.unknown', 'Check the command', '先看原文', '原文を確認', '원문 확인', 'Voir la commande', 'Ver el comando'),
    ('card.readSite %@', 'Read a page on %@', '要读取 %@ 的网页', '%@ のページを読み込みたい', '%@ 페이지를 읽으려고 합니다', 'Lire une page de %@', 'Leer una página de %@'),
    # The buttons.
    ('q.own', 'Write my own', '都不合适，自己写', '自分で書く', '직접 쓰기', 'Autre réponse', 'Otra respuesta'),
    ('btn.back', 'Put back', '放回', '戻す', '되돌리기', 'Remettre', 'Devolver'),
    ('btn.open', 'Open', '打开', '開く', '열기', 'Ouvrir', 'Abrir'),
    ('btn.merge', 'Merge', '合并', 'マージ', '병합', 'Fusionner', 'Fusionar'),
    ('btn.release', 'Release', '发布', '公開', '출시', 'Publier', 'Publicar'),
    ('btn.verify', 'Checked', '验过了', '確認済み', '확인함', 'Vérifié', 'Revisado'),
    ('btn.start', 'Start', '开始', '開始', '시작', 'Lancer', 'Empezar'),
    ('closing.app.commitNote', 'Saving keeps a version on this computer that you can go back to. Nothing is merged or uploaded.', '「存好」是在这台电脑上存成一版，以后能退回来；不合并，也不上传。', 'このコンピュータに 1 つの版として保存し、あとで戻せます。マージもアップロードもしません。', '이 컴퓨터에 한 버전으로 저장해 나중에 되돌릴 수 있습니다. 병합도 업로드도 하지 않습니다.', 'Une version est gardée sur cet ordinateur, vous pourrez y revenir. Rien n’est fusionné ni envoyé.', 'Se guarda una versión en esta computadora y podrás volver a ella. No se fusiona ni se sube nada.'),
    # Home.
    ('home.running', 'Working', '运行中', '実行中', '실행 중', 'En cours', 'En curso'),
    ('home.toMerge', 'Done, ready to merge', '改好了，等你合并', '完成、マージ待ち', '완료, 병합 대기', 'Terminé, à fusionner', 'Listo para fusionar'),
    ('home.all', 'All', '全部', 'すべて', '전체', 'Tout', 'Todo'),
    # The line below when more than 5 tasks are running on Home (same as the phone’s pane.moreLeft).
    ('home.runMore %lld', '%lld more', '还有 %lld 件', 'ほか %lld 件', '%lld건 더', 'Encore %lld', '%lld más'),
    # Changed to “5H” and “7D”; the full names quota.h5 / quota.d7 are unchanged.
    ('home.q5', '5H', '5H', '5H', '5H', '5H', '5H'),
    ('home.q7', '7D', '7D', '7D', '7D', '7D', '7D'),
    ('today.openTask', 'Open it', '打开那件事', '開く', '작업 열기', 'Ouvrir', 'Abrir'),
    ('today.details', 'Details', '详情', '詳細', '자세히', 'Détails', 'Detalles'),
    # A task's own page.
    ('detail.used', 'Usage and cost', '用量和花费', '使用量と費用', '사용량과 비용', 'Utilisation et coût', 'Uso y costo'),
    ('detail.allDone', 'All done', '都做完了', '全部できました', '모두 끝났어요', 'Tout est fait', 'Todo hecho'),
    ('more.slash', 'Slash command', '斜杠命令', 'スラッシュコマンド', '슬래시 명령', 'Commande slash', 'Comando slash'),
    ('more.stopped', 'Slash commands don’t run in a window stopped on the computer.', '在电脑上被停下的窗口，斜杠命令也跑不了。', 'コンピュータで停止されたウィンドウでは、スラッシュコマンドも実行できません。', '컴퓨터에서 멈춘 창에서는 슬래시 명령도 실행할 수 없습니다.', 'Les commandes slash ne s’exécutent pas dans une fenêtre arrêtée sur l’ordinateur.', 'Los comandos slash no se ejecutan en una ventana detenida en la computadora.'),
    ('more.hide', 'Ignore this task', '忽略这个任务', 'このタスクを無視', '이 작업 무시', 'Ignorer cette tâche', 'Ignorar esta tarea'),
    ('day.formatWeek', 'EEE, MMM d', 'M 月 d 日 EEE', 'M月d日(EEE)', 'M월 d일 (EEE)', 'EEE d MMM', 'EEE, d MMM'),
    ('day.formatSlash', 'M/d', 'M/d', 'M/d', 'M/d', 'd/M', 'd/M'),
    ('percent %lld', '%lld%%', '%lld%%', '%lld%%', '%lld%%', '%lld\xa0%%', '%lld\xa0%%'),
    ('log.option %lld', 'option %lld', '第 %lld 个选项', '%lld 番目の選択肢', '%lld번째 선택지', 'option %lld', 'opción %lld'),
    ('log.parts', 'several questions', '几个问题', 'いくつかの質問', '여러 질문', 'plusieurs questions', 'varias preguntas'),
]
