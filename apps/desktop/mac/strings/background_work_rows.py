
ROWS = [
    # Background work says which one it is; open it to stop them one by one (same wording as the phone’s bg.*)
    ('bg.cmd %@', 'Background command: %@', '后台命令：%@', '裏で動いているコマンド：%@', '백그라운드 명령: %@', 'Commande en arrière-plan : %@', 'Comando en segundo plano: %@'),
    ('bg.cmdBare', 'A command is running in the background', '有一条后台命令在跑', '裏でコマンドが動いています', '백그라운드에서 명령이 실행 중', 'Une commande tourne en arrière-plan', 'Hay un comando en segundo plano'),
    ('bg.helper %@', 'Helper working on: %@', '帮手在做：%@', 'ヘルパーが作業中：%@', '도우미 작업 중: %@', 'Un assistant s’occupe de : %@', 'Un ayudante trabaja en: %@'),
    ('bg.helperBare', 'A helper is working', '有个帮手在做', 'ヘルパーが作業中', '도우미가 작업 중', 'Un assistant travaille', 'Un ayudante está trabajando'),
    ('bg.monitor %@', 'Watching: %@', '在盯着：%@', '見張り中：%@', '지켜보는 중: %@', 'Surveille : %@', 'Vigilando: %@'),
    ('bg.monitorBare', 'Watching for a change', '在盯着一件事的变化', '変化を見張っています', '변화를 지켜보는 중', 'Surveille un changement', 'Vigilando un cambio'),
    ('bg.flow %@', 'Workflow running: %@', '一套流程在跑：%@', '一連の作業が実行中：%@', '작업 흐름 실행 중: %@', 'Enchaînement en cours : %@', 'Flujo en marcha: %@'),
    ('bg.flowBare', 'A workflow is running', '一套流程在跑', '一連の作業が実行中', '작업 흐름 실행 중', 'Un enchaînement est en cours', 'Hay un flujo en marcha'),
    ('bg.watch', 'Watching a web page for changes', '在盯着一个网页有没有变化', 'Web ページの変化を見張っています', '웹 페이지 변화를 지켜보는 중', 'Surveille les changements d’une page web', 'Vigilando cambios en una página web'),
    ('bg.other %@', 'In the background: %@', '后台：%@', '裏で：%@', '백그라운드: %@', 'En arrière-plan : %@', 'En segundo plano: %@'),
    ('bg.many %lld %@', '%lld things in the background · %@', '后台还有 %lld 件 · %@', '裏であと %lld 件 · %@', '백그라운드에 %lld건 · %@', '%lld tâches en arrière-plan · %@', '%lld tareas en segundo plano · %@'),
    ('bg.title', 'Still running in the background', '还在后台跑的', '裏でまだ動いているもの', '백그라운드에서 아직 실행 중', 'Encore en cours en arrière-plan', 'Aún en segundo plano'),
    ('bg.body', 'This turn is done, but these are still running. When they finish, Claude picks up on its own. Stop any you don’t need.', '这一轮做完了，这些还在后台跑。跑完 Claude 会自己接着做；不要了可以停掉。', 'このターンは終わりましたが、これらはまだ裏で動いています。終わると Claude が自分で続きをします。いらないものは止められます。', '이번 차례는 끝났지만 이것들은 아직 실행 중이에요. 끝나면 Claude가 알아서 이어서 해요. 필요 없는 건 멈출 수 있어요.', 'Ce tour est terminé, mais ceci tourne encore. Une fois fini, Claude reprend tout seul. Arrêtez ce dont vous n’avez plus besoin.', 'Esta ronda terminó, pero esto sigue en marcha. Cuando acabe, Claude seguirá solo. Detén lo que no necesites.'),
    ('bg.started %@', 'Started %@', '%@ 开始', '%@ に開始', '%@ 시작', 'Lancé à %@', 'Empezó a las %@'),
    ('bg.stop', 'Stop', '停掉', '止める', '멈추기', 'Arrêter', 'Detener'),
    ('bg.stopped', 'Stopped', '已停掉', '止めました', '멈췄어요', 'Arrêté', 'Detenido'),
    # The line for tapping “Stop and say it first” was later changed to “Send now”; see queued_messages.py
    # Image on a new-task compose box: a small square thumbnail that opens full size on tap (same wording as the phone’s picked.*)
    ('picked.open', 'View larger', '看大图', '大きく見る', '크게 보기', 'Voir en grand', 'Ver en grande'),
    ('picked.remove', 'Remove this one', '去掉这张', 'これを外す', '이것 빼기', 'Retirer celle-ci', 'Quitar esta'),
    # A new task goes straight to the “Starting” page once sent; if it cannot start, back to the compose page (same wording as the phone’s newtask.backToEdit / keptAll)
    ('new.backToEdit', 'Go back and edit', '回去改', '戻って直す', '돌아가서 고치기', 'Revenir modifier', 'Volver a editar'),
    ('new.keptAll', 'Your words and pictures are still there.', '写的话和图都还在。', '書いた文章と画像はそのまま残っています。', '쓴 글과 사진은 그대로 남아 있어요.', 'Votre texte et vos images sont toujours là.', 'Tu texto y tus imágenes siguen ahí.'),
    ('new.openingSlow', 'Still not open after a minute. Starting Claude Code on the computer may be stuck; take a look there.', '一分钟了还没开起来，可能卡在电脑上启动 Claude Code 这一步，到电脑上看看', '1 分たっても開きません。パソコンで Claude Code を起動するところで止まっているかもしれません。パソコンで確かめてください', '1분이 지나도 열리지 않습니다. 컴퓨터에서 Claude Code를 시작하는 단계에서 멈췄을 수 있으니 컴퓨터에서 확인하세요', 'Toujours pas ouverte après une minute. Le démarrage de Claude Code sur l’ordinateur est peut-être bloqué ; allez voir.', 'Sigue sin abrirse tras un minuto. Puede que el inicio de Claude Code en la computadora esté atascado; míralo allí.'),
]
