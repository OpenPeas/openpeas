# “Run” in a reply: a one-line code box marked as a command and “! command”
# carry “Run”; clicking ticks it on the spot, the command runs as is in that task’s window, and the command and result go back into the conversation. Same thing and same wording as the phone (detail.run*, task.run.*),
# where the phone says “tap” the Mac says “click”; English tap becomes click.
ROWS = [
    ('detail.run', 'Run', '运行', '実行', '실행', 'Exécuter', 'Ejecutar'),
    ('detail.runSentShort', 'Sent', '已送去跑', '送信済み', '보냄', 'Envoyé', 'Enviado'),
    ('detail.runLabel %@', 'Run: %@', '运行：%@', '実行：%@', '실행: %@', 'Exécuter : %@', 'Ejecutar: %@'),
    ('detail.runTaken', 'Your computer got it · running; anything that needs your OK shows a card', '电脑收到了 · 在跑，要你允许的会出卡', 'パソコンが受け取りました · 実行中。許可が必要なものはカードが出ます', '컴퓨터가 받았어요 · 실행 중, 허락이 필요하면 카드가 떠요', 'Votre ordinateur l’a reçu · en cours ; ce qui demande votre accord affiche une carte', 'Tu computadora lo recibió · ejecutando; lo que necesite tu permiso mostrará una tarjeta'),
    ('detail.runDone', 'Done, and the result went to Claude', '跑完了，结果交给它了', '実行が終わり、結果を渡しました', '다 실행했고 결과를 넘겼어요', 'Terminé, le résultat a été transmis à Claude', 'Terminado; el resultado se le pasó a Claude'),
    ('task.run.window_closed', 'The window isn’t open, so it didn’t run. Send a message to bring it back, then click Run', '窗口没开着，没跑。先发一句话让它接着做，再点运行', 'ウインドウが開いていないため実行していません。メッセージを送って呼び戻してから、もう一度「実行」を押してください', '창이 열려 있지 않아 실행하지 않았어요. 메시지를 보내 다시 불러온 뒤 실행을 누르세요', 'La fenêtre n’est pas ouverte : rien n’a été exécuté. Envoyez un message pour la rappeler, puis cliquez sur Exécuter', 'La ventana no está abierta, así que no se ejecutó. Envía un mensaje para traerla de vuelta y luego haz clic en Ejecutar'),
    ('task.run.window_stopped', 'The window was stopped on your computer, so it didn’t run. Carry on at the computer', '窗口在电脑上停过，没跑，要回电脑接着做', 'パソコンでウインドウが止められたため実行していません。パソコンで続けてください', '컴퓨터에서 창이 멈춰서 실행하지 않았어요. 컴퓨터에서 이어서 하세요', 'La fenêtre a été arrêtée sur votre ordinateur : rien n’a été exécuté. Continuez sur l’ordinateur', 'La ventana se detuvo en tu computadora, así que no se ejecutó. Sigue en la computadora'),
    ('task.run.ran_not_handed', 'The command ran, but the window was stopped on your computer, so Claude didn’t get the result', '命令已经跑了，但窗口在电脑上停过，结果没交给 Claude', 'コマンドは実行されましたが、パソコンでウインドウが止められたため、結果は Claude に渡っていません', '명령은 실행됐지만 컴퓨터에서 창이 멈춰서 결과를 Claude에 넘기지 못했어요', 'La commande a été exécutée, mais la fenêtre a été arrêtée sur votre ordinateur : Claude n’a pas reçu le résultat', 'El comando se ejecutó, pero la ventana se detuvo en tu computadora y Claude no recibió el resultado'),
    ('detail.runOutput', 'What it printed:', '它打出来的：', '出力：', '출력된 내용:', 'Ce qu’elle a affiché :', 'Lo que mostró:'),
    ('detail.runNoOutput', 'It printed nothing', '它什么都没打出来', '何も出力されませんでした', '아무것도 출력되지 않았어요', 'Elle n’a rien affiché', 'No mostró nada'),
    # fallback for the desktop app window (switch off by default): says it to Claude on your behalf so it runs it
    ('detail.runAsked', 'Sent to Claude to run', '交给 Claude 去跑了', 'Claude に実行を頼みました', 'Claude에게 실행을 맡겼어요', 'Envoyé à Claude pour l’exécuter', 'Enviado a Claude para que lo ejecute'),
    # copy button at the top right of the code box (hover hint and screen reader), same as the phone’s common.copy / common.copied
    ('detail.copyCode', 'Copy', '拷贝', 'コピー', '복사', 'Copier', 'Copiar'),
    ('detail.codeCopied', 'Copied', '已拷贝', 'コピーしました', '복사됨', 'Copié', 'Copiado'),
    ('task.run.refused_person', 'You didn’t allow it, so it didn’t run', '你没允许，没跑', '許可しなかったため実行していません', '허락하지 않아서 실행하지 않았어요', 'Vous ne l’avez pas autorisé : rien n’a été exécuté', 'No lo permitiste, así que no se ejecutó'),
    ('task.run.refused_no_answer', 'Nobody answered whether to allow it, so it didn’t run', '没人答要不要允许，没跑', '許可するか誰も答えなかったため実行していません', '허락할지 아무도 답하지 않아 실행하지 않았어요', 'Personne n’a répondu à la demande d’autorisation : rien n’a été exécuté', 'Nadie respondió si permitirlo, así que no se ejecutó'),
    ('task.run.refused_rule', 'Your computer’s permission settings don’t allow this one, so it didn’t run', '电脑上的权限设置不让跑这条，没跑', 'パソコンの権限設定でこれは許可されていないため実行していません', '컴퓨터의 권한 설정이 이 명령을 막아 실행하지 않았어요', 'Les réglages d’autorisation de votre ordinateur l’interdisent : rien n’a été exécuté', 'La configuración de permisos de tu computadora no lo permite, así que no se ejecutó'),
    ('task.run.failed', 'Couldn’t confirm it ran. You can click again', '没确认跑了没有，可以再点一次', '実行できたか確認できませんでした。もう一度押せます', '실행됐는지 확인하지 못했어요. 다시 누를 수 있어요', 'Impossible de confirmer l’exécution. Vous pouvez cliquer à nouveau', 'No se pudo confirmar que se ejecutó. Puedes hacer clic otra vez'),
    ('task.run.stopped', 'Stopped, so it didn’t run', '已停下，没跑', '止めたため実行していません', '멈춰서 실행하지 않았어요', 'Arrêté : rien n’a été exécuté', 'Detenido, así que no se ejecutó'),
]
