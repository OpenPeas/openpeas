# “Later” and “Done”, feedback to Claude
# (reasons, “Tell Claude”, “Your habits”), and the permission cards’ one-tap pause, “Allow
# all of this kind from now on”, “Let look-only commands run”. Each row: key, then en, zh-Hans, ja, ko, fr, es.

ROWS = [
    # Later / done
    ('today.later', 'Later', '稍后', 'あとで', '나중에', 'Plus tard', 'Más tarde'),
    ('today.done', 'Done', '做好了', '済んだ', '했어요', 'C’est fait', 'Hecho'),
    ('today.doneAlready', 'Already done', '已经做好了', 'もう済んでいる', '이미 했어요', 'Déjà fait', 'Ya está hecho'),
    ('today.laterHead', 'For later', '稍后做', 'あとでやる', '나중에 할 일', 'Pour plus tard', 'Para más tarde'),
    ('today.acted.ignore', 'Ignored, may be suggested again', '已忽略 · 以后可能再建议', '無視しました · また提案されることがあります', '무시함 · 나중에 다시 제안될 수 있습니다', 'Ignorée, pourra être suggérée à nouveau', 'Ignorada, puede volver a sugerirse'),
    ('today.acted.done', 'Done, won’t be suggested again', '做好了 · 以后不再建议', '済み · もう提案しません', '완료 · 다시 제안하지 않아요', 'Faite, ne sera plus suggérée', 'Hecha, no se volverá a sugerir'),
    ('today.acted.later', 'Moved to “For later” below', '放到下面「稍后做」了', '下の「あとでやる」に入れました', '아래 ‘나중에 할 일’로 옮겼어요', 'Placé dans « Pour plus tard » plus bas', 'Movida a “Para más tarde” abajo'),
    ('today.acted.never', 'Won’t be suggested again', '以后不再建议', 'もう提案しません', '다시 제안하지 않아요', 'Ne sera plus suggéré', 'No se volverá a sugerir'),
    ('today.acted.start', 'Started, a new task is open', '已开始 · 开了新任务', '開始しました · 新しいタスクを開きました', '시작함 · 새 작업을 열었어요', 'Commencée, une nouvelle tâche est ouverte', 'Empezada, se abrió una tarea nueva'),
    ('today.acted.snooze', 'Will remind you tomorrow', '明天再提醒你', '明日また知らせます', '내일 다시 알려 드립니다', 'Rappel demain', 'Te lo recordaré mañana'),
    ('today.undo', 'Undo', '撤销', '元に戻す', '실행 취소', 'Annuler', 'Deshacer'),
    # Feedback
    ('today.reasonAsk', 'Why? Pick one so the next ones fit better (optional)', '为什么？选一个，下次更准（可不选）', 'なぜ？選ぶと次から合いやすくなります（任意）', '왜요? 하나 고르면 다음 제안이 더 정확해져요(선택)', 'Pourquoi ? Choisissez pour des suggestions plus justes (facultatif)', '¿Por qué? Elige una para acertar más la próxima vez (opcional)'),
    ('today.reason.already_done', 'Already done', '已经做了', 'もうやった', '이미 했어요', 'Déjà fait', 'Ya lo hice'),
    ('today.reason.not_important', 'Not important', '不重要', '重要じゃない', '중요하지 않아요', 'Pas important', 'No es importante'),
    ('today.reason.bad_timing', 'Bad timing', '时机不对', 'タイミングが違う', '때가 아니에요', 'Pas le bon moment', 'No es el momento'),
    ('today.reason.wrong', 'Not right', '说得不对', '内容が違う', '내용이 틀렸어요', 'Pas juste', 'No es correcto'),
    ('today.reasonThanks', 'Noted. The next suggestions will take it into account.', '记下了，下次出建议会参考', '記録しました。次の提案で参考にします', '기록했어요. 다음 제안에 참고할게요', 'C’est noté, les prochaines suggestions en tiendront compte', 'Anotado: las próximas sugerencias lo tendrán en cuenta'),
    ('today.tellClaude', 'Tell Claude', '告诉 Claude', 'Claude に伝える', 'Claude에게 알려 주기', 'Dire à Claude', 'Decirle a Claude'),
    ('today.tellSmall', 'Write a line; Claude reads it next time it makes suggestions, before its own guesses.', '写一句，下次出建议时 Claude 会读到，比 Claude 自己的推断优先。', '一言書くと、次の提案のときに Claude が読み、自分の推測より優先します。', '한 줄 쓰면 다음 제안 때 Claude가 읽고, 자기 추측보다 먼저 따라요.', 'Écrivez une phrase : Claude la lira la prochaine fois, avant ses propres suppositions.', 'Escribe una frase: Claude la leerá la próxima vez, antes que sus propias suposiciones.'),
    ('today.tellPlaceholder', 'For example: this client is no longer with us', '比如：这个客户已经不做了', '例：このお客さんとはもう取引していない', '예: 이 고객과는 더 이상 거래하지 않아요', 'Par exemple : ce client n’est plus avec nous', 'Por ejemplo: este cliente ya no trabaja con nosotros'),
    ('today.tellSend', 'Save', '记下', '記録する', '저장', 'Enregistrer', 'Guardar'),
    ('today.tellSaved', 'Saved. Claude reads it next time.', '记下了，下次出建议会读到', '記録しました。次の提案で読みます', '저장했어요. 다음 제안 때 읽어요', 'Enregistré, Claude le lira la prochaine fois', 'Guardado: Claude lo leerá la próxima vez'),
    ('today.feedbackUsed %lld', 'Used %lld of your recent choices', '参考了你最近 %lld 次反馈', '最近のあなたの反応 %lld 件を参考にしました', '최근 반응 %lld건을 참고했어요', 'Tient compte de %lld de vos choix récents', 'Tuvo en cuenta %lld de tus elecciones recientes'),
    ('today.habitsUsed', 'Your habits it took into account:', '这次参考的你的习惯：', '今回参考したあなたの習慣：', '이번에 참고한 내 습관:', 'Vos habitudes prises en compte :', 'Tus hábitos que tuvo en cuenta:'),
    ('set.habits', 'Your habits', '你的习惯', 'あなたの習慣', '내 습관', 'Vos habitudes', 'Tus hábitos'),
    ('set.habitsSmall', 'What Claude learned from how you handle suggestions; it reads these first when making new ones. Delete any that are wrong — a deleted one is never written back.', 'Claude 从你对建议的点选里总结出来的，出建议时会先读这几条。不对的可以删掉，删掉的不会再写回来。', '提案へのあなたの反応から Claude がまとめたもので、次の提案ではまずこれを読みます。違うものは削除できます。削除したものは二度と書き戻されません。', '제안을 어떻게 처리했는지 보고 Claude가 정리한 것으로, 새 제안을 만들 때 먼저 읽어요. 틀린 건 지울 수 있고, 지운 건 다시 쓰이지 않아요.', 'Ce que Claude a appris de vos réactions aux suggestions ; il les lit d’abord pour les suivantes. Supprimez celles qui sont fausses : elles ne reviendront pas.', 'Lo que Claude aprendió de cómo tratas las sugerencias; las lee primero al hacer otras. Borra las que no sean ciertas: no se volverán a escribir.'),
    ('set.habitsEmpty', 'None yet. As you handle more suggestions, a few will show up here.', '还没有。你对建议点得多了，这里会出现几条。', 'まだありません。提案への反応が増えると、ここにいくつか出てきます。', '아직 없어요. 제안을 더 처리하면 여기에 몇 개 생겨요.', 'Rien pour l’instant. À mesure que vous traitez des suggestions, quelques-unes apparaîtront ici.', 'Todavía nada. Cuando trates más sugerencias, aparecerán algunas aquí.'),
    ('set.habitRemove', 'Delete', '删掉', '削除', '삭제', 'Supprimer', 'Eliminar'),
    # Permission cards
    ('card.allowedLine %@', '%@ · allowed', '%@ · 已允许', '%@ · 許可しました', '%@ · 허용함', '%@ · autorisé', '%@ · permitido'),
    ('btn.allowAlwaysKind %@', 'Always allow “%@…”', '以后 %@ 开头的都允许', '「%@」で始まるものは今後許可', '앞으로 ‘%@’로 시작하면 허용', 'Toujours autoriser « %@… »', 'Permitir siempre “%@…”'),
    ('auto.readOnly', 'Let look-only commands run', '只看不改的命令不用问我', '見るだけのコマンドは聞かない', '보기만 하는 명령은 묻지 않기', 'Ne pas demander pour les commandes qui ne font que regarder', 'No preguntar por comandos que solo miran'),
    ('auto.readOnlySmall', 'Commands that only look (listing files, checking for changes, reading the history) go ahead and are noted in Activity. Anything that changes things, runs tests or reaches outside the project still asks.', '列文件、看改动状态、看记录这类只看不改的命令直接放行，记在操作记录里。会改东西的、跑测试的、到项目外面的照样问你。', 'ファイル一覧、変更の確認、履歴を見るなど、見るだけのコマンドはそのまま通し、操作記録に残します。何かを変える、テストを実行する、プロジェクトの外に出るものは今までどおり聞きます。', '파일 목록, 변경 확인, 기록 보기처럼 보기만 하는 명령은 바로 통과시키고 작업 기록에 남겨요. 무언가를 바꾸거나 테스트를 돌리거나 프로젝트 밖으로 나가는 건 그대로 물어요.', 'Les commandes qui ne font que regarder (lister les fichiers, voir les modifications, lire l’historique) passent et sont notées dans le journal. Tout ce qui modifie, lance des tests ou sort du projet demande toujours.', 'Los comandos que solo miran (listar archivos, ver cambios, leer el historial) pasan y quedan en el registro. Lo que cambia algo, ejecuta pruebas o sale del proyecto sigue preguntando.'),
    ('log.kind.clone', 'Your clone', '你的分身', 'あなたの分身', '내 분신', 'Votre clone', 'Tu clon'),
    ('log.kind.auto_read', 'Allowed automatically, only looks', '自动放行 · 只看不改', '自動で許可 · 見るだけ', '자동 허용 · 보기만', 'Autorisé automatiquement, regarde seulement', 'Permitido automáticamente, solo mira'),
]
