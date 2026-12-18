# The “Done” card (merge card), in plain words
# (“Merge into main” is understood, what was done is the point): which task, what it did
# (each save’s line), which files, “Merge into {main}” and what merging and leaving it do; Claude’s own
# words and the exact sentence under “Details”. Rows: (key, en, zh-Hans, ja, ko, fr, es).
ROWS = [
    ('merge.btn %@', 'Merge into %@', '合并到 %@', '%@ にマージ', '%@에 병합', 'Fusionner dans %@', 'Fusionar en %@'),
    ('merge.after %@', 'After merging, this project’s %@ on this computer has these changes. Nothing is uploaded.', '合并后，这台电脑上这个项目的 %@ 里就有这些改动，不会传到网上。', 'マージすると、このコンピュータにあるこのプロジェクトの %@ にこの変更が入ります。ネットには上げません。', '병합하면 이 컴퓨터에 있는 이 프로젝트의 %@에 이 변경이 들어갑니다. 인터넷에는 올리지 않습니다.', 'Après la fusion, %@ de ce projet sur cet ordinateur contient ces changements. Rien n’est envoyé en ligne.', 'Tras fusionar, %@ de este proyecto en esta computadora tendrá estos cambios. No se sube nada.'),
    ('merge.doneTitle', 'What this task did:', '这次做了：', '今回やったこと：', '이번에 한 일:', 'Ce qui a été fait :', 'Lo que se hizo:'),
    ('merge.noList %@', 'Done, not merged into %@ yet.', '改好了，还没合并到 %@。', '完成しました。まだ %@ にマージしていません。', '다 됐고, 아직 %@에 병합하지 않았습니다.', 'Terminé, pas encore fusionné dans %@.', 'Terminado, aún sin fusionar en %@.'),
    ('merge.type', 'Done', '做完了', '完了', '완료', 'Terminé', 'Terminado'),
    ('merge.files %lld %@', 'Files changed (%lld): %@', '改了 %lld 个文件：%@', '変更したファイル（%lld 個）：%@', '바뀐 파일 %lld개: %@', 'Fichiers modifiés (%lld) : %@', 'Archivos cambiados (%lld): %@'),
    ('merge.filesN %lld', 'Files changed: %lld', '改了 %lld 个文件', '変更したファイル：%lld 個', '바뀐 파일: %lld개', 'Fichiers modifiés : %lld', 'Archivos cambiados: %lld'),
    ('merge.sep', ', ', '、', '、', ', ', ', ', ', '),
    ('merge.more', 'Show all', '展开', 'すべて表示', '모두 보기', 'Tout afficher', 'Ver todo'),
    ('merge.less', 'Show less', '收起', '閉じる', '접기', 'Réduire', 'Ver menos'),
    ('merge.later', 'Not now? Nothing is lost, you can merge it from Tasks any time.', '先不合也不会丢，「任务」页里随时能合。', '今マージしなくても消えません。「タスク」からいつでもマージできます。', '지금 병합하지 않아도 없어지지 않습니다. 「작업」에서 언제든 병합할 수 있습니다.', 'Pas maintenant ? Rien n’est perdu : vous pourrez fusionner depuis Tâches à tout moment.', '¿Ahora no? No se pierde nada: puedes fusionarlo desde Tareas cuando quieras.'),
    ('merge.details', 'Details', '细节', '詳細', '자세히', 'Détails', 'Detalles'),
    ('merge.says %@', 'OpenPeas will tell the window: %@', '会替你对窗口说：%@', 'ウィンドウにこう伝えます：%@', '창에 이렇게 전합니다: %@', 'OpenPeas dira à la fenêtre : %@', 'OpenPeas le dirá a la ventana: %@'),
    ('merge.notify', 'Is done and waiting for you', '做完了，等你确认', '完了して確認を待っています', '완료되어 확인을 기다립니다', 'Est terminé et vous attend', 'Terminó y te espera'),
    ('merge.unsent', 'That Claude window hasn’t picked this up — it may have closed. Click again to reopen it in the background and try again.', 'Claude 那个窗口还没接这句话，可能已经关了。再点一次，会在后台把它重新打开再说。', 'その Claude のウィンドウがまだ受け取っていません。閉じたのかもしれません。もう一度クリックすると、裏で開き直して伝えます。', '그 Claude 창이 아직 받지 않았습니다. 닫혔을 수 있습니다. 다시 클릭하면 백그라운드에서 다시 열어 전합니다.', 'Cette fenêtre Claude ne l’a pas encore reçu ; elle est peut-être fermée. Cliquez à nouveau pour la rouvrir en arrière-plan et réessayer.', 'Esa ventana de Claude aún no lo ha recibido; puede que esté cerrada. Haz clic otra vez para reabrirla en segundo plano y volver a intentarlo.'),
    ('merge.lastSaid', 'What Claude said last:', 'Claude 最后说：', 'Claude の最後の言葉：', 'Claude가 마지막으로 한 말:', 'Dernier message de Claude :', 'Lo último que dijo Claude:'),
]
