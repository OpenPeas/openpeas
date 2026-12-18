# “Conversation and process”, one line
# in time order. The steps between two sentences fold into a line, a line under your message says that it
# waits its turn, each turn ends with how it ended, and one line under it all says what it does now.
# Each row: key, then en, zh-Hans, ja, ko, fr, es. English counts have their plurals in plurals.py.

ROWS = [
    # The folded line between two sentences: its parts joined by fold.sep, the first letter raised.
    ('fold.run %lld', 'ran %lld commands', '跑了 %lld 条命令', 'コマンドを %lld 件実行', '명령 %lld개 실행', '%lld commandes lancées', '%lld comandos ejecutados'),
    ('fold.edit %lld', 'changed %lld files', '改了 %lld 个文件', 'ファイルを %lld 件変更', '파일 %lld개 수정', '%lld fichiers modifiés', '%lld archivos cambiados'),
    ('fold.read %lld', 'read %lld files', '看了 %lld 个文件', 'ファイルを %lld 件確認', '파일 %lld개 확인', '%lld fichiers lus', '%lld archivos leídos'),
    ('fold.search %lld', 'searched %lld times', '查找了 %lld 次', '%lld 回検索', '%lld번 검색', '%lld recherches', '%lld búsquedas'),
    ('fold.agent %lld', 'sent %lld helpers', '派了 %lld 个帮手', '手伝いを %lld 人出した', '도우미 %lld명 보냄', '%lld assistants envoyés', '%lld ayudantes enviados'),
    ('fold.web %lld', 'looked up the web %lld times', '查了 %lld 次网页', 'ウェブを %lld 回調べた', '웹 %lld번 찾아봄', '%lld recherches sur le web', '%lld consultas en la web'),
    ('fold.sep', ', ', '、', '、', ', ', ', ', ', '),
    ('fold.failed %lld', '%lld steps failed', '%lld 步出错', '%lld 件エラー', '%lld개 오류', '%lld étapes en échec', '%lld pasos fallaron'),
    # Each step when the line is opened.
    ('step.read', 'Read a file', '看文件', 'ファイルを確認', '파일 확인', 'Lecture d’un fichier', 'Leyó un archivo'),
    ('step.edit', 'Changed a file', '改文件', 'ファイルを変更', '파일 수정', 'Fichier modifié', 'Cambió un archivo'),
    ('step.search', 'Searched the files', '查找文件', 'ファイルを検索', '파일 검색', 'Recherche dans les fichiers', 'Buscó en los archivos'),
    ('step.agent', 'Sent a helper', '派帮手', '手伝いを出した', '도우미를 보냄', 'Assistant envoyé', 'Envió un ayudante'),
    ('step.web', 'Looked up the web', '查网页', 'ウェブを調べた', '웹을 찾아봄', 'Recherche sur le web', 'Buscó en la web'),
    ('step.failed', 'Failed', '出错了', 'エラー', '오류', 'Échec', 'Falló'),
    # How long: seconds, minutes and seconds, minutes, hours and minutes.
    ('dur.s %lld', '%lld s', '%lld 秒', '%lld 秒', '%lld초', '%lld s', '%lld s'),
    ('dur.ms %lld %lld', '%1$lld min %2$lld s', '%1$lld 分 %2$lld 秒', '%1$lld 分 %2$lld 秒', '%1$lld분 %2$lld초', '%1$lld min %2$lld s', '%1$lld min %2$lld s'),
    ('dur.m %lld', '%lld min', '%lld 分钟', '%lld 分', '%lld분', '%lld min', '%lld min'),
    ('dur.hm %lld %lld', '%1$lld h %2$lld min', '%1$lld 小时 %2$lld 分', '%1$lld 時間 %2$lld 分', '%1$lld시간 %2$lld분', '%1$lld h %2$lld min', '%1$lld h %2$lld min'),
    # Under a turn's last words: how it ended.
    ('end.done %@', 'Completed · took %@', '已完成 · 用了 %@', '完了 · %@', '완료 · %@ 걸림', 'Terminé · %@', 'Completado · %@'),
    ('end.failed %@', 'Stopped by an error · ran %@', '出错停下了 · 做了 %@', 'エラーで停止 · %@', '오류로 멈춤 · %@ 진행', 'Arrêté par une erreur · %@', 'Detenido por un error · %@'),
    ('end.failedQuick', 'Stopped by an error', '出错停下了', 'エラーで停止', '오류로 멈춤', 'Arrêté par une erreur', 'Detenido por un error'),
    ('end.stopped %@', 'Stopped · ran %@', '已停止 · 做了 %@', '停止 · %@', '중지됨 · %@ 진행', 'Arrêté · %@', 'Detenido · %@'),
    ('end.stoppedQuick', 'Stopped', '已停止', '停止', '중지됨', 'Arrêté', 'Detenido'),
    # Under your latest message while the window works.
    # What it does now, under the conversation.
    ('beat.runN %lld %@', 'Working · %1$lld commands · %2$@', '运行中 · 跑 %1$lld 条命令 · %2$@', '実行中 · コマンド %1$lld 件 · %2$@', '실행 중 · 명령 %1$lld개 · %2$@', 'En cours · %1$lld commandes · %2$@', 'En curso · %1$lld comandos · %2$@'),
    ('beat.helpers %lld %@', '%1$lld helpers working · %2$@', '%1$lld 个帮手在做 · %2$@', '手伝い %1$lld 人が作業中 · %2$@', '도우미 %1$lld명이 하는 중 · %2$@', '%1$lld assistants au travail · %2$@', '%1$lld ayudantes trabajando · %2$@'),
    ('beat.thinking %@', 'Working · %@', '运行中 · %@', '実行中 · %@', '실행 중 · %@', 'En cours · %@', 'En curso · %@'),
    ('detail.newBelow', 'New activity', '有新动态', '新しい動き', '새 소식', 'Du nouveau', 'Novedades'),
]
