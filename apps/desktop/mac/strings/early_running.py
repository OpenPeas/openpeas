# Shows “Working” on the spot after sending; if nothing has really started after 20 seconds, grey text says which step it is stuck at.
# Same wording as the phone (detail.early.*).
ROWS = [
    ('early.send', 'The computer hasn’t received this yet, still sending', '电脑还没收到这句，还在送', 'まだコンピュータに届いていません。送信中です', '컴퓨터가 아직 받지 못했습니다. 보내는 중입니다', 'L’ordinateur ne l’a pas encore reçu, envoi en cours', 'La computadora aún no lo ha recibido; sigue enviándose'),
    ('early.open', 'The computer is still opening this task', '电脑还在开这个任务', 'コンピュータがまだこのタスクを開いています', '컴퓨터가 아직 이 작업을 여는 중입니다', 'L’ordinateur ouvre encore cette tâche', 'La computadora sigue abriendo esta tarea'),
    ('early.wake', 'The computer is still waking this window', '电脑还在叫醒这个窗口', 'コンピュータがまだこのウィンドウを起こしています', '컴퓨터가 아직 이 창을 깨우는 중입니다', 'L’ordinateur réveille encore cette fenêtre', 'La computadora sigue despertando esta ventana'),
    ('early.hand', 'The computer got it and hasn’t passed it to the window yet', '电脑收到了，还没交进窗口', 'コンピュータは受け取りました。まだウィンドウに渡していません', '컴퓨터가 받았고 아직 창에 넘기지 않았습니다', 'L’ordinateur l’a reçu, pas encore transmis à la fenêtre', 'La computadora lo recibió y aún no lo ha pasado a la ventana'),
    ('early.start', 'The window got it and hasn’t started yet', '窗口收到了，还没开始动', 'ウィンドウは受け取りました。まだ動き出していません', '창이 받았고 아직 시작하지 않았습니다', 'La fenêtre l’a reçu, mais n’a pas encore commencé', 'La ventana lo recibió y aún no ha empezado'),
    # “Working” is pinned above the compose box in two lines; open it to read it all (same wording as the phone’s detail.now*)
    ('now.others %lld', '+%lld more', '等 %lld 条', 'ほか %lld 件', '외 %lld개', '+%lld autres', '+%lld más'),
    ('now.sheetTitle', 'What it’s doing now', '它现在在做什么', 'いまやっていること', '지금 하고 있는 일', 'Ce qu’il fait en ce moment', 'Lo que está haciendo ahora'),
    ('now.justRan', 'Just finished', '刚跑完', 'さっき終わったもの', '방금 끝남', 'Vient de finir', 'Acaba de terminar'),
    ('now.step', 'Current step', '正在做这一步', 'いまの手順', '지금 단계', 'Étape en cours', 'Paso actual'),
    ('now.agentLabel', 'A helper is on it', '帮手在做', 'ヘルパーが作業中', '도우미가 하는 중', 'Un assistant s’en occupe', 'Un ayudante está en ello'),
    # Stop was clicked while the computer was waking the window (same wording as the phone’s detail.saidStopped)
    ('receipt.stopped', 'Stopped. This message wasn’t sent', '已停下，这句没发出去', '止めました。このメッセージは送っていません', '멈췄습니다. 이 메시지는 보내지 않았습니다', 'Arrêtée. Ce message n’a pas été envoyé', 'Detenida. Este mensaje no se envió'),
    ('now.othersHelpers %lld', '+%lld more', '等 %lld 个', 'ほか %lld 件', '외 %lld개', '+%lld autres', '+%lld más'),
]
