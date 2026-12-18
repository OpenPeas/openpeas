
# Each row: key, then en, zh-Hans, ja, ko, fr, es.
ROWS = [
    # What a task at work does this moment, on Home’s and Tasks’ cards, no time.
    ('beat.runNow', 'Working · command', '运行中 · 跑命令', '実行中 · コマンド', '실행 중 · 명령', 'En cours · commande', 'En curso · comando'),
    ('beat.thinkingNow', 'Working', '运行中', '実行中', '실행 중', 'En cours', 'En curso'),
    # The line over the command running, and its dark block.
    ('beat.runShort %@', 'Working · command · %@', '运行中 · 跑命令 · %@', '実行中 · コマンド · %@', '실행 중 · 명령 · %@', 'En cours · commande · %@', 'En curso · comando · %@'),
    ('now.more %lld', '%lld more running', '还有 %lld 条在跑', 'ほかに %lld 件を実行中', '%lld개 더 실행 중', 'encore %lld en cours', '%lld más en curso'),
    ('cmd.all', 'Click to see the whole command', '点一下看整条命令', 'クリックでコマンド全体を表示', '클릭하면 명령 전체 보기', 'Cliquer pour voir toute la commande', 'Haz clic para ver el comando entero'),
    ('cmd.fold', 'Click to fold it', '点一下收起', 'クリックで折りたたむ', '클릭하면 접기', 'Cliquer pour replier', 'Haz clic para plegarlo'),
    # The checklist card’s head, as Home’s card.
    ('steps.atN %lld', 'On step %lld', '正在第 %lld 步', 'ステップ %lld を実行中', '%lld단계 진행 중', 'Étape %lld en cours', 'En el paso %lld'),
    # No words in the box; what VoiceOver says it is.
    ('composer.label', 'Message to it', '写给它的话', 'このタスクへのメッセージ', '이 작업에 보낼 말', 'Message pour la tâche', 'Mensaje para la tarea'),
    ('new.label', 'Message to it', '写给它的话', 'このタスクへのメッセージ', '이 작업에 보낼 말', 'Message pour la tâche', 'Mensaje para la tarea'),
    # Words sent while it works; slow is not lost.
    # A message goes in as soon as the current step is done, without waiting for the whole round
    # Changed back to “this round”: the desktop app’s official window interface says a plugin’s message must wait until it is idle, so “this step is done” cannot be done (seen waiting 20 minutes)
    # receipt.pcGot / pcGotAway wording changed and moved to queued_messages.py
    ('send.slow', 'Still sending…', '还在送…', 'まだ送信中…', '아직 보내는 중…', 'Envoi toujours en cours…', 'Todavía enviando…'),
    # Usual auto asks only before what is on the list; the rest of the list under “Details”.
    ('tier.autoSmall', 'Asks you only before deleting, uploading, publishing a new version, or touching passwords and keys; the rest it does itself', '只在删东西、传到网上、发布新版本、碰密码钥匙这类事时问你，其余它自己做', '削除、アップロード、新しいバージョンの公開、パスワードや鍵に触れるときだけ確認し、それ以外は自分で進めます', '삭제, 업로드, 새 버전 공개, 비밀번호·키를 건드릴 때만 묻고, 나머지는 알아서 해요', 'Ne vous demande qu’avant de supprimer, d’envoyer en ligne, de publier une version ou de toucher aux mots de passe et clés ; le reste, il le fait seul', 'Solo te pregunta antes de borrar, subir algo, publicar una versión o tocar contraseñas y claves; lo demás lo hace sola'),
    ('tier.details', 'Details', '细节', '詳細', '자세히', 'Détails', 'Detalles'),
    ('tier.alsoHead', 'These ask you too', '这些也会来问你', 'これらも確認します', '이런 일도 물어봐요', 'Ceci vous est aussi demandé', 'Esto también te lo pregunta'),
    ('auto.base.routine', 'Not on the list that always asks you', '不在一定来问你的单子上', '必ず確認するリストに入っていない', '꼭 묻는 목록에 없음', 'Absent de la liste qui vous est toujours demandée', 'No está en la lista que siempre te pregunta'),
    ('auto.base.tool', 'Claude Code’s own tools', 'Claude Code 自带的工具', 'Claude Code 標準のツール', 'Claude Code 기본 도구', 'Les outils intégrés de Claude Code', 'Las herramientas propias de Claude Code'),
    ('tier.also0', 'Putting it on a server', '装到服务器上', 'サーバーへの反映', '서버에 올리기', 'Mettre en place sur un serveur', 'Ponerlo en un servidor'),
    ('tier.also1', 'Changing a database’s structure', '改数据库的结构', 'データベースの構造の変更', '데이터베이스 구조 변경', 'Modifier la structure d’une base de données', 'Cambiar la estructura de una base de datos'),
    ('tier.also2', 'Changing services in the cloud', '动云上的服务', 'クラウド上のサービスの変更', '클라우드 서비스 변경', 'Modifier des services dans le cloud', 'Cambiar servicios en la nube'),
    ('tier.also3', 'Sending messages out for you', '替你往外发消息', 'あなたの代わりにメッセージを送る', '대신 밖으로 메시지 보내기', 'Envoyer des messages à votre place', 'Enviar mensajes por ti'),
    ('tier.also4', 'Writing files outside the project', '写项目以外的文件', 'プロジェクト外のファイルへの書き込み', '프로젝트 밖 파일 쓰기', 'Écrire des fichiers hors du projet', 'Escribir archivos fuera del proyecto'),
    ('tier.also5', 'Changing the files under the version history', '改版本记录的底层文件', '履歴の内部ファイルの変更', '버전 기록 내부 파일 변경', 'Modifier les fichiers internes de l’historique', 'Cambiar los archivos internos del historial'),
    ('tier.also6', 'Changing permissions and system settings', '改权限和系统设置', '権限とシステム設定の変更', '권한과 시스템 설정 변경', 'Modifier les autorisations et réglages système', 'Cambiar permisos y la configuración del sistema'),
    ('tier.also7', 'Changing the automatic checks’ setup', '改自动检查的配置', '自動チェックの設定変更', '자동 검사 설정 변경', 'Modifier la configuration des vérifications automatiques', 'Cambiar la configuración de las comprobaciones automáticas'),
    ('tier.also8', 'Changing Claude Code’s own settings', '改 Claude Code 自己的设置', 'Claude Code 自体の設定変更', 'Claude Code 자체 설정 변경', 'Modifier les réglages de Claude Code', 'Cambiar la configuración de Claude Code'),
    ('auto.standardSmall', 'Tasks set to “Routine auto” ask you only before deleting, uploading, publishing a new version, or touching passwords and keys; the rest they do themselves.', '权限设成「常规自动」的任务：只在删东西、传到网上、发布新版本、碰密码钥匙这类事时问你，其余它自己做。', '「通常オート」のタスクは、削除、アップロード、新しいバージョンの公開、パスワードや鍵に触れるときだけ確認し、それ以外は自分で進めます。', '「일반 자동」 작업은 삭제, 업로드, 새 버전 공개, 비밀번호·키를 건드릴 때만 묻고, 나머지는 알아서 해요.', 'Les tâches en « Auto standard » ne vous demandent qu’avant de supprimer, d’envoyer en ligne, de publier une version ou de toucher aux mots de passe et clés ; le reste, elles le font seules.', 'Las tareas en “Auto estándar” solo te preguntan antes de borrar, subir algo, publicar una versión o tocar contraseñas y claves; lo demás lo hacen solas.'),
    ('card.autoFromNowSmall', 'Allows this one; from now on it asks only before deleting, uploading, publishing a new version, or touching passwords and keys, and does the rest itself, until you change it in the task.', '先允许这一条；之后只在删东西、传到网上、发布新版本、碰密码钥匙这类事时问你，其余它自己做；要改回在任务里改。', 'これを許可し、以後は削除、アップロード、新しいバージョンの公開、パスワードや鍵に触れるときだけ確認し、それ以外は自分で進めます。戻すときはタスクの中で変えてください。', '이번 것을 허용하고, 앞으로는 삭제, 업로드, 새 버전 공개, 비밀번호·키를 건드릴 때만 묻고 나머지는 알아서 해요. 되돌리려면 작업 안에서 바꾸세요.', 'Autorise celle-ci ; ensuite, ne vous demande qu’avant de supprimer, d’envoyer en ligne, de publier une version ou de toucher aux mots de passe et clés, et fait le reste seul, jusqu’à ce que vous changiez cela dans la tâche.', 'Permite esta; a partir de ahora solo pregunta antes de borrar, subir algo, publicar una versión o tocar contraseñas y claves, y hace lo demás sola, hasta que lo cambies en la tarea.'),
]
