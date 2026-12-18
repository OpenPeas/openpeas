"""模式照 Claude Code 官方五种，加第六种 Don't ask 排最后：名字六种语言都不翻，和 Claude 底栏写的一样；说明才翻。"""
ROWS = [
    ('mode.label', 'Mode', '模式', 'モード', '모드', 'Mode', 'Modo'),
    ('mode.auto', 'Auto', 'Auto', 'Auto', 'Auto', 'Auto', 'Auto'),
    ('mode.default', 'Manual', 'Manual', 'Manual', 'Manual', 'Manual', 'Manual'),
    ('mode.acceptEdits', 'Accept edits', 'Accept edits', 'Accept edits', 'Accept edits', 'Accept edits', 'Accept edits'),
    ('mode.plan', 'Plan', 'Plan', 'Plan', 'Plan', 'Plan', 'Plan'),
    ('mode.bypassPermissions', 'Bypass permissions', 'Bypass permissions', 'Bypass permissions', 'Bypass permissions', 'Bypass permissions', 'Bypass permissions'),
    ('mode.dontAsk', "Don't ask", "Don't ask", "Don't ask", "Don't ask", "Don't ask", "Don't ask"),
    ('mode.autoSmall', 'It decides what to allow by itself', '放不放行由它自己判断', '許可するかどうかを自分で判断します', '허용할지 스스로 판단합니다', 'Il décide seul de ce qu’il autorise', 'Decide por sí mismo qué permitir'),
    ('mode.defaultSmall', 'Always asks before making changes', '改东西之前都先问你', '変更の前に必ず確認します', '변경하기 전에 항상 묻습니다', 'Demande toujours avant de modifier', 'Siempre pregunta antes de cambiar algo'),
    ('mode.acceptEditsSmall', 'Edits files without asking; asks for the rest', '改文件不问你，别的照样问', 'ファイルの編集は確認なし、ほかは確認します', '파일 수정은 묻지 않고, 나머지는 묻습니다', 'Modifie les fichiers sans demander ; demande pour le reste', 'Edita archivos sin preguntar; pregunta lo demás'),
    ('mode.planSmall', 'Makes a plan first, acts after you agree', '先出计划，你同意了再动手', '先に計画を出し、同意後に作業します', '먼저 계획을 내고, 동의하면 작업합니다', 'Fait d’abord un plan, agit après votre accord', 'Primero hace un plan y actúa cuando aceptas'),
    ('mode.bypassPermissionsSmall', 'Asks nothing, allows everything. Enable it in Claude first', '什么都不问，全部放行。要先在 Claude 里启用', '何も確認せず、すべて許可します。先に Claude で有効にしてください', '아무것도 묻지 않고 모두 허용합니다. 먼저 Claude에서 켜야 합니다', 'Ne demande rien, autorise tout. À activer d’abord dans Claude', 'No pregunta nada, lo permite todo. Actívalo antes en Claude'),
    ('mode.dontAskSmall', 'Only reads files and does what you allowed beforehand; skips the rest without asking', '只看文件和做事先允许过的，别的一律不做，也不问你', 'ファイルの閲覧と、事前に許可したことだけを行います。ほかは確認せずに行いません', '파일 보기와 미리 허용한 일만 합니다. 나머지는 묻지 않고 하지 않습니다', 'Lit les fichiers et fait seulement ce que vous avez autorisé ; ignore le reste sans demander', 'Solo lee archivos y hace lo que permitiste antes; lo demás no lo hace y no pregunta'),
    ('mode.dontAskStarted', "Can't switch once a task has started. Pick it for a new task", '任务开始后换不成，开新任务时选', 'タスク開始後は切り替えられません。新しいタスクで選んでください', '작업이 시작된 뒤에는 바꿀 수 없습니다. 새 작업에서 고르세요', 'Impossible de changer une fois la tâche lancée. Choisissez-le pour une nouvelle tâche', 'No se puede cambiar una vez empezada la tarea. Elígelo para una tarea nueva'),
    ('mode.help', 'The same mode as in Claude’s own picker.', '和 Claude 底栏的模式是同一个。', 'Claude の下部バーと同じモードです。', 'Claude 아래쪽 막대의 모드와 같습니다.', 'Le même mode que dans le sélecteur de Claude.', 'El mismo modo que en el selector de Claude.'),
    ('mode.askSet %@', 'Set this task to %@? Once allowed, what you send from your phone runs in it. Asked once per new task', '把这件任务设成 %@？点允许以后，从手机发的话就按它跑，每件新任务问一次', 'このタスクを %@ にしますか？許可すると、スマホから送った内容はそのモードで動きます。新しいタスクごとに一度確認します', '이 작업을 %@(으)로 설정할까요? 허용하면 휴대폰에서 보낸 내용이 그 모드로 실행됩니다. 새 작업마다 한 번 묻습니다', 'Passer cette tâche en %@ ? Une fois autorisé, ce que vous envoyez depuis le téléphone s’exécute dans ce mode. Demandé une fois par nouvelle tâche', '¿Poner esta tarea en %@? Una vez permitido, lo que envíes desde el teléfono se ejecuta en ese modo. Se pregunta una vez por tarea nueva'),
]
