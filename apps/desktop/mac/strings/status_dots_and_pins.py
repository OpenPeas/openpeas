
# Status dots, status text in the official wording, pinning, view by status, date subheadings, “New results” on Home, reordering of “Needs input” cards.
# Same wording as the phone (tasks.st*, home.*, fmt.dayBefore). Keys that already existed (wait.allow, run.doing, etc.) had their values changed in their own tables.
ROWS = [
    # status text follows the official wording
    ('tasks.stBehind', 'Working · background', '运行中 · 后台', '実行中 · バックグラウンド', '실행 중 · 백그라운드', 'En cours · arrière-plan', 'En curso · segundo plano'),
    ('tasks.stNeed', 'Needs input', '需要你', '入力待ち', '입력 필요', 'Action requise', 'Requiere acción'),
    ('tasks.stAnswerN %lld', 'Needs input · %lld questions', '需要你 · 回答 %lld 个问题', '入力待ち · 質問 %lld 件', '입력 필요 · 질문 %lld개', 'Action requise · %lld questions', 'Requiere acción · %lld preguntas'),
    ('tasks.stPlan', 'Needs input · review plan', '需要你 · 看计划', '入力待ち · プラン確認', '입력 필요 · 계획 확인', 'Action requise · voir le plan', 'Requiere acción · ver el plan'),
    ('tasks.stRelease', 'Needs input · review release', '需要你 · 看这次发什么', '入力待ち · リリース確認', '입력 필요 · 릴리스 확인', 'Action requise · voir la version', 'Requiere acción · ver la versión'),
    ('tasks.stFresh', 'Unread', '有新结果', '未読', '읽지 않음', 'Non lue', 'No leída'),
    ('tasks.stStopped', 'Stopped', '已停止', '停止', '중지됨', 'Arrêtée', 'Detenida'),
    # the “New results” block on Home (that block and “Mark all seen” were removed; home.fresh is still used for the “By status” subheading on the Tasks page), the “Needs input” subheading
    ('home.needYou', 'Needs input', '需要你', '入力待ち', '입력 필요', 'Action requise', 'Requiere acción'),
    ('home.fresh', 'Unread', '有新结果', '未読', '읽지 않음', 'Non lue', 'No leída'),
    ('tasks.seen', 'Mark read', '看过了', '既読', '읽음', 'Lu', 'Leído'),
    # cards that need a tap to answer are expanded and say what is being asked
    ('home.goAnswer', 'Answer', '去回答', '回答する', '답하기', 'Répondre', 'Responder'),
    ('home.goPlan', 'View plan', '去看计划', 'プランを見る', '계획 보기', 'Voir le plan', 'Ver el plan'),
    ('home.goRelease', 'See what ships', '去看这次发什么', '内容を見る', '내용 보기', 'Voir le contenu', 'Ver el contenido'),
    ('home.moreParts %lld', '%lld more', '还有 %lld 题', 'ほか %lld 件', '외 %lld개', '%lld de plus', '%lld más'),
    # pinning
    ('tasks.pin', 'Pin', '置顶', 'ピン留め', '고정', 'Épingler', 'Fijar'),
    ('tasks.unpin', 'Unpin', '取消置顶', 'ピン解除', '고정 해제', 'Désépingler', 'Desfijar'),
    ('tasks.pinned', 'Pinned', '置顶', 'ピン留め', '고정됨', 'Épinglées', 'Fijadas'),
    # how the Tasks page is ordered (one button opens a menu), date subheadings
    ('tasks.byTime', 'By time', '按时间', '時間順', '시간순', 'Par date', 'Por fecha'),
    ('tasks.byState', 'By status', '按状态', '状態別', '상태별', 'Par état', 'Por estado'),
    ('tasks.viewSay', 'How tasks are arranged', '任务怎么排', 'タスクの並べ方', '작업 정렬 방식', 'Organisation des tâches', 'Cómo se ordenan las tareas'),
    ('tasks.grpRest', 'Other', '其他', 'その他', '기타', 'Autres', 'Otras'),
    ('tasks.earlier', 'Earlier', '更早', 'それ以前', '이전', 'Plus tôt', 'Anteriores'),
    # the time at the top right of a card; two days ago is written as a Chinese word for it. English has no such word, so it is “-”, and the code writes the date on seeing “-” (no table cell may be empty)
    ('day.dayBefore', '-', '前天', '一昨日', '그저께', 'Avant-hier', 'Anteayer'),
]
