# “Suggest a new task”: the window proposes starting another task; the Claude desktop app shows the card only on the computer;
# CouchShip shows one on the Mac and the phone, with three ways to reply. Same thing as on the phone (pane.proposal*).
ROWS = [
    ('proposal.tag', 'Wants a separate task', '想另开一个任务', '別のタスクを始めたい', '다른 작업을 따로 시작하려고 해요', 'Veut lancer une tâche à part', 'Quiere empezar otra tarea aparte'),
    ('proposal.start', 'Start', '开始', '始める', '시작', 'Lancer', 'Empezar'),
    ('proposal.here', 'Do it in this window', '在这个窗口做', 'このウィンドウでやる', '이 창에서 하기', 'Le faire dans cette fenêtre', 'Hacerlo en esta ventana'),
    ('proposal.drop', 'Not needed', '不用了', 'いらない', '필요 없어요', 'Pas besoin', 'No hace falta'),
    ('proposal.show', 'See what it would do', '看它要做什么', '何をするか見る', '무엇을 할지 보기', 'Voir ce qu’elle ferait', 'Ver qué haría'),
    ('proposal.hide', 'Hide', '收起', '閉じる', '접기', 'Masquer', 'Ocultar'),
    ('proposal.note', 'Start opens a new task for it and tells this window when it’s done. If you leave it, it stays here, and you can also pick in Claude’s own window.', '点「开始」会另开一个新任务去做，做完告诉这个窗口；不点就一直放着，在 Claude 的窗口里点也行。', '「始める」で新しいタスクを開いて進め、終わったらこのウィンドウに伝えます。そのままにしても残り、Claude のウインドウで選ぶこともできます。', '「시작」을 누르면 새 작업을 열어 진행하고, 끝나면 이 창에 알려요. 그대로 두면 계속 남아 있고, Claude 창에서 골라도 돼요.', '« Lancer » ouvre une nouvelle tâche et prévient cette fenêtre quand elle a fini. Sinon, la proposition reste ici, et vous pouvez aussi choisir dans la fenêtre de Claude.', '“Empezar” abre una tarea nueva y avisa a esta ventana cuando termine. Si no, la propuesta sigue aquí y también puedes elegir en la ventana de Claude.'),
    ('proposal.waitTitle', 'Waiting for you to pick: a separate task, or do it in this window', '在等你选：另开一个任务，还是就在这个窗口做', '選択待ち：別のタスクにするか、このウィンドウでやるか', '선택을 기다려요: 다른 작업으로 할지, 이 창에서 할지', 'Attend votre choix : une tâche à part, ou dans cette fenêtre', 'Esperando tu elección: otra tarea aparte, o en esta ventana'),
    ('proposal.waitNote', 'You can’t pick this here. Pick in Claude’s own window.', '这里选不了，要在 Claude 的窗口里点。', 'ここでは選べません。Claude のウインドウで選んでください。', '여기서는 고를 수 없어요. Claude 창에서 골라 주세요.', 'Impossible de choisir ici. Choisissez dans la fenêtre de Claude.', 'No se puede elegir aquí. Elige en la ventana de Claude.'),
    ('proposal.saidHere %@', 'Do “%@” in this window, no separate task', '就在这个窗口做「%@」，不用另开', '「%@」はこのウィンドウでやって、別にしなくていい', '「%@」은 이 창에서 해 주세요, 따로 열지 않아도 돼요', 'Faire « %@ » dans cette fenêtre, sans tâche à part', 'Haz “%@” en esta ventana, sin tarea aparte'),
    ('proposal.saidDrop %@', 'No need for a separate task: “%@”', '不用另开「%@」', '「%@」は別のタスクにしなくていい', '「%@」은 따로 열지 않아도 돼요', 'Pas besoin de tâche à part : « %@ »', 'No hace falta otra tarea para “%@”'),
]
