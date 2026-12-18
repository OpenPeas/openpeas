# the task’s last line “Usage … · $…” with the money whole, the suggestion buttons on Today’s cards,
# no “Don’t mention again”, “What you did” in four groups of numbers, and Home in place of the page “Needs input”.
# Each row: key, then en, zh-Hans, ja, ko, fr, es.

ROWS = [
    # After the model's capsule; the money follows on its own, always whole.
    ('task.usageShort %@', '%@ used', '用量 %@', '使用量 %@', '사용량 %@', '%@ utilisés', '%@ usados'),

    # The line under the buttons says only what “Later” and “Ignore” do.
    # As on the phone: it is said on Home, where there is no “For later” below.
    ('today.hintLaterIgnore', 'Later: kept under “For later” in Today · Ignore: not today, may come back',
     '稍后：放到今日页最下面的「稍后做」，一直留着 · 忽略：今天不做，以后可能再建议',
     'あとで：「今日」の一番下「あとでやる」に残ります · 無視：今日はやらない、また提案されるかもしれません',
     '나중에: ‘오늘’ 맨 아래 ‘나중에 할 일’에 남아요 · 무시: 오늘은 안 함, 나중에 다시 제안될 수 있어요',
     'Plus tard : gardé dans « Pour plus tard », en bas d’Aujourd’hui · Ignorer : pas aujourd’hui, pourra revenir',
     'Más tarde: queda en “Para más tarde”, al final de Hoy · Ignorar: hoy no, puede volver'),
    ('today.hintIgnore', 'Ignore: not today, may come back', '忽略：今天不做，以后可能再建议',
     '無視：今日はやらない、また提案されることも', '무시: 오늘은 안 함, 나중에 다시 제안될 수 있음',
     'Ignorer : pas aujourd’hui, peut revenir', 'Ignorar: hoy no, puede volver'),
    ('today.hintRevisit', 'Later: kept under “For later” in Today · Ignore: remind me tomorrow · Dismiss: no more reminders about this', '稍后：放到今日页最下面的「稍后做」，一直留着 · 忽略：明天再提醒 · 不用再提醒：这件以后不再提醒', 'あとで：「今日」の一番下「あとでやる」に残ります · 無視：明日また知らせます · もう知らせない：この件はもう知らせません', '나중에: ‘오늘’ 맨 아래 ‘나중에 할 일’에 남아요 · 무시: 내일 다시 알림 · 다시 알리지 않기: 이 일은 더 알리지 않아요', 'Plus tard : gardé dans « Pour plus tard », en bas d’Aujourd’hui · Ignorer : me le rappeler demain · Ne plus rappeler : plus aucun rappel', 'Más tarde: queda en “Para más tarde”, al final de Hoy · Ignorar: recordármelo mañana · No recordar más: no más avisos de esto'),

    # “What you did”, four groups of numbers, three stretches.
    # The block’s title follows the switch (as on the phone): “What you did yesterday”, “What you did on Nov 28”, “What you did in the last 7 days”, “What you did since installing”.
    ('recap.titleYesterday', 'What you did yesterday', '昨天你做了', '昨日やったこと', '어제 한 일', 'Ce que vous avez fait hier', 'Lo que hiciste ayer'),
    ('recap.titleOn %@', 'What you did on %@', '%@你做了', '%@にやったこと', '%@에 한 일', 'Ce que vous avez fait le %@', 'Lo que hiciste el %@'),
    ('recap.titleWeek', 'What you did in the last 7 days', '近 7 天你做了', '直近 7 日にやったこと', '최근 7일 동안 한 일', 'Ce que vous avez fait ces 7 derniers jours', 'Lo que hiciste en los últimos 7 días'),
    ('recap.titleAll', 'What you did since install', '装上以来你做了', 'インストール以来やったこと', '설치 이후 한 일', 'Ce que vous avez fait depuis le début', 'Lo que hiciste desde el inicio'),
    ('recap.week', 'Last 7 days', '近 7 天', '直近 7 日', '최근 7일', '7 derniers jours', 'Últimos 7 días'),
    ('recap.all', 'Since install', '装上以来', 'インストール以来', '설치 이후', 'Depuis le début', 'Desde el inicio'),
    ('recap.g.made', 'What got finished', '做成了什么', '仕上がったもの', '해낸 일', 'Ce qui est terminé', 'Lo que quedó hecho'),
    ('recap.g.work', 'How much work', '干了多少活', 'どれだけ作業したか', '얼마나 일했나', 'Quantité de travail', 'Cuánto trabajo'),
    ('recap.g.saved', 'What you didn’t have to do', '替你省了多少事', 'あなたの手間を省いた分', '대신 덜어 준 일', 'Ce qui vous a été épargné', 'Lo que te ahorraste'),
    ('recap.g.used', 'What it used', '用了多少', '使った量', '쓴 양', 'Ce qui a été utilisé', 'Lo que se usó'),
    ('recap.done', 'tasks finished', '件事做完了', '件のタスク完了', '개 작업 끝냄', 'tâches terminées', 'tareas terminadas'),
    ('recap.merges', 'merges', '次合并', '回のマージ', '번 병합', 'fusions', 'fusiones'),
    # “Go live” stays in Chinese; elsewhere the short form of “Publish a new version” as already translated (en publish, never release).
    ('recap.releases', 'versions published', '次上线', '回の公開', '번 공개', 'versions publiées', 'versiones publicadas'),
    ('recap.files', 'files changed', '个文件改过', '個のファイルを変更', '개 파일 수정', 'fichiers modifiés', 'archivos cambiados'),
    ('recap.lines', 'lines changed', '行代码改动', '行のコード変更', '줄 코드 변경', 'lignes modifiées', 'líneas cambiadas'),
    ('recap.commands', 'commands run', '条命令跑过', '個のコマンド実行', '개 명령 실행', 'commandes lancées', 'comandos ejecutados'),
    ('recap.claudeHours', 'hours Claude worked for you', '小时 Claude 替你干', '時間 Claude が代わりに作業', '시간 Claude가 대신 일함', 'heures de travail de Claude pour vous', 'horas trabajó Claude por ti'),
    ('recap.claudeMin', 'minutes Claude worked for you', '分钟 Claude 替你干', '分 Claude が代わりに作業', '분 Claude가 대신 일함', 'minutes de travail de Claude pour vous', 'minutos trabajó Claude por ti'),
    ('recap.auto', 'answered for you by auto-approve', '次自动放行替你答了', '回 自動許可が代わりに回答', '번 자동 허용이 대신 답함', 'réponses auto à votre place', 'respuestas automáticas por ti'),
    ('recap.phone', 'handled on your phone', '次你在手机上处理', '回 スマホで対応', '번 휴대폰에서 처리', 'traitées sur votre téléphone', 'resueltas en tu teléfono'),
    ('recap.tokens', 'used', '用量', '使用量', '사용량', 'utilisés', 'usados'),
    ('recap.usd', 'at API prices', '折合 API 费用', 'API 料金換算', 'API 요금 환산', 'au tarif de l’API', 'a precios de la API'),
    ('recap.countingSince %@', 'Counted since %@', '%@起才开始算', '%@から集計', '%@부터 집계', 'Compté depuis le %@', 'Contado desde el %@'),
    ('recap.notCounted %@', 'Not counted yet for these days (counted since %@)', '这段时间还没开始算（%@起才算）', 'この期間はまだ集計していません（%@から集計）', '이 기간은 아직 집계 전이에요(%@부터 집계)', 'Pas encore compté pour ces jours (compté depuis le %@)', 'Aún no se contaba esos días (se cuenta desde el %@)'),
    # The same under a 1 (「1 version published」); Chinese, Japanese and Korean have one form.
    ('recap.done.one', 'task finished', '件事做完了', '件のタスク完了', '개 작업 끝냄', 'tâche terminée', 'tarea terminada'),
    ('recap.merges.one', 'merge', '次合并', '回のマージ', '번 병합', 'fusion', 'fusión'),
    ('recap.releases.one', 'version published', '次上线', '回の公開', '번 공개', 'version publiée', 'versión publicada'),
    ('recap.files.one', 'file changed', '个文件改过', '個のファイルを変更', '개 파일 수정', 'fichier modifié', 'archivo cambiado'),
    ('recap.lines.one', 'line changed', '行代码改动', '行のコード変更', '줄 코드 변경', 'ligne modifiée', 'línea cambiada'),
    ('recap.commands.one', 'command run', '条命令跑过', '個のコマンド実行', '개 명령 실행', 'commande lancée', 'comando ejecutado'),
    ('recap.claudeHours.one', 'hour Claude worked for you', '小时 Claude 替你干', '時間 Claude が代わりに作業', '시간 Claude가 대신 일함', 'heure de travail de Claude pour vous', 'hora trabajó Claude por ti'),
    ('recap.claudeMin.one', 'minute Claude worked for you', '分钟 Claude 替你干', '分 Claude が代わりに作業', '분 Claude가 대신 일함', 'minute de travail de Claude pour vous', 'minuto trabajó Claude por ti'),
    ('recap.auto.one', 'answered for you by auto-approve', '次自动放行替你答了', '回 自動許可が代わりに回答', '번 자동 허용이 대신 답함', 'réponse auto à votre place', 'respuesta automática por ti'),
    ('recap.phone.one', 'handled on your phone', '次你在手机上处理', '回 スマホで対応', '번 휴대폰에서 처리', 'traitée sur votre téléphone', 'resuelta en tu teléfono'),
    ('recap.openHint', 'Lists them below', '在下面列出是哪些', '下に一覧を表示', '아래에 목록 표시', 'Les liste en dessous', 'Las muestra debajo'),
    ('recap.noList', 'No list was kept for these days', '这段时间的明细没有留下', 'この期間の明細は残っていません', '이 기간의 목록은 남아 있지 않아요', 'Aucune liste n’a été gardée pour ces jours', 'No se guardó la lista de esos días'),
    ('recap.more %lld', '%lld more not listed', '还有 %lld 条没列出', 'ほかに %lld 件（一覧には出していません）', '목록에 없는 %lld개 더 있음', '%lld de plus non listés', '%lld más sin listar'),
    ('recap.detailFrom %@', 'Before %@ only the numbers were kept', '%@以前的只留了数字', '%@より前は数字だけ残しています', '%@ 이전은 숫자만 남아 있어요', 'Avant le %@, seuls les chiffres ont été gardés', 'Antes del %@ solo se guardaron los números'),
    # What was answered on the phone (lists.phone text: a card's choice as the core keeps it).
    ('recap.ans.allow', 'Allow', '允许', '許可', '허용', 'Autoriser', 'Permitir'),
    ('recap.ans.deny', 'Don’t allow', '不允许', '許可しない', '허용 안 함', 'Ne pas autoriser', 'No permitir'),
    ('recap.ans.merge', 'Merge', '合并', 'マージ', '병합', 'Fusionner', 'Fusionar'),
    ('recap.ans.release', 'Publish a new version', '发布新版本', '新しいバージョンを公開', '새 버전 공개', 'Publier une nouvelle version', 'Publicar una versión nueva'),
    # A row whose task the computer no longer has (its record was cleared): grey, opens nothing.
    ('recap.gone', 'This task’s record has been cleared', '这个任务的记录已经清掉了', 'このタスクの記録はもう消えています', '이 작업의 기록은 이미 지워졌어요', 'L’historique de cette tâche a été effacé', 'El registro de esta tarea ya se borró'),
    ('recap.nFiles %lld', '%lld files', '%lld 个文件', '%lld 個のファイル', '파일 %lld개', '%lld fichiers', '%lld archivos'),
    ('recap.nCommands %lld', '%lld commands', '%lld 条命令', '%lld 個のコマンド', '명령 %lld개', '%lld commandes', '%lld comandos'),

    # Home.
    ('rail.home', 'Home', '首页', 'ホーム', '홈', 'Accueil', 'Inicio'),
    ('home.emptyTitle', 'Nothing needs you right now', '现在没有要你管的事', 'いま対応が必要なことはありません', '지금 처리할 일이 없어요', 'Rien ne vous attend pour l’instant', 'Nada te necesita por ahora'),
    # The card when there is nothing at all: the same three lines on the phone.
    ('home.emptyBody', 'What needs your decision, what’s done and what’s running all show up here',
     '要你定的事、做好的事和在跑的任务都会出现在这里',
     '判断が必要なこと、できたこと、実行中のタスクはここに出ます',
     '결정할 일, 끝난 일, 실행 중인 작업이 모두 여기에 나타나요',
     'Ce qui attend votre décision, ce qui est fait et ce qui tourne s’affiche ici',
     'Lo que necesita tu decisión, lo hecho y lo que está en curso aparece aquí'),
    ('home.emptyButton', 'New task', '新任务', '新しいタスク', '새 작업', 'Nouvelle tâche', 'Nueva tarea'),
]
