# The command list that pops up when you type “/” in the compose box: command names follow the user’s own Claude Code (computer.commands),
# the common ones get a plain-language line written by us, the rest show only the command name. The phone’s language files (slash.cmd.*, slash.more) are generated from the same source,
# so change both together: edit here, then run scripts/gen_slash_strings.py. These come first in the list (in the order below), then the rest of the commands Claude lists.
DESC = [
    ('compact', 'Shorten the conversation so far to free up room; add what to keep', '把前面的对话压短，腾出地方；后面可以写要留下什么', 'これまでの会話を短くまとめて余裕を作る。残したいことを後に書けます', '지금까지의 대화를 줄여 공간 확보. 남길 내용을 뒤에 쓸 수 있어요', 'Résumer la conversation pour libérer de la place ; ajoutez ce qu’il faut garder', 'Resumir la conversación para liberar espacio; agrega qué conservar'),
    ('usage', 'See what it cost and how much of your limits is used', '看花了多少、额度用了多少', '使った金額と上限の使用量を見る', '쓴 비용과 한도 사용량 보기', 'Voir le coût et l’usage de vos limites', 'Ver el costo y cuánto llevas de tus límites'),
    ('context', 'See how full this task’s memory is', '看这个任务的记忆占了多少', 'このタスクの記憶がどれだけ埋まっているか見る', '이 작업의 기억이 얼마나 찼는지 보기', 'Voir le remplissage de la mémoire de cette tâche', 'Ver cuánto ocupa la memoria de esta tarea'),
    ('rename', 'Rename this task; add the new name', '给这个任务改名，后面写新名字', 'このタスクの名前を変える。新しい名前を後に書きます', '이 작업 이름 바꾸기. 새 이름을 뒤에 쓰세요', 'Renommer cette tâche ; ajoutez le nouveau nom', 'Cambiar el nombre de esta tarea; agrega el nuevo'),
    ('recap', 'Sum up in one line where this task is', '用一句话说说这个任务做到哪了', 'このタスクがどこまで進んだか一行でまとめる', '이 작업이 어디까지 왔는지 한 줄로 요약', 'Résumer en une ligne où en est la tâche', 'Resumir en una línea cómo va esta tarea'),
    ('clear', 'Start over with an empty conversation; the old one is kept', '清空对话重新开始，原来的对话还留着', '会話を空にしてやり直す。前の会話は残ります', '대화를 비우고 새로 시작. 이전 대화는 남아요', 'Repartir d’une conversation vide ; l’ancienne est gardée', 'Empezar de cero; la conversación anterior se guarda'),
    ('code-review', 'Check the changes for mistakes', '检查这次的改动有没有错', '今回の変更に誤りがないか確認する', '이번 변경에 오류가 없는지 확인', 'Vérifier les modifications pour trouver des erreurs', 'Revisar los cambios en busca de errores'),
    ('simplify', 'Tidy up the changed code and drop what isn’t needed', '把这次改的代码理顺，去掉多余的', '今回変えたコードを整理し、余計なものを削る', '바꾼 코드를 정리하고 불필요한 부분 제거', 'Remettre au propre le code modifié et retirer le superflu', 'Ordenar el código cambiado y quitar lo que sobra'),
    ('security-review', 'Check the changes for security problems', '检查这次的改动有没有安全问题', '今回の変更にセキュリティの問題がないか確認する', '이번 변경에 보안 문제가 없는지 확인', 'Vérifier les modifications côté sécurité', 'Revisar los cambios en busca de fallos de seguridad'),
    ('verify', 'Actually try it out to confirm the change works', '真的跑一遍，确认改的东西管用', '実際に動かして、変更が効いているか確かめる', '직접 실행해 변경이 제대로 되는지 확인', 'Essayer pour de vrai et confirmer que ça marche', 'Probarlo de verdad para confirmar que funciona'),
    ('run', 'Start this project’s app and look at it', '把这个项目的程序跑起来看看', 'このプロジェクトのアプリを動かして見てみる', '이 프로젝트의 앱을 실행해 보기', 'Lancer l’app de ce projet pour voir', 'Abrir la app de este proyecto para verla'),
    ('init', 'Write a guide to the project so Claude knows it better', '给项目写一份说明，让 Claude 以后更懂它', 'プロジェクトの説明を書き、Claude が理解しやすくする', '프로젝트 안내를 써서 Claude가 더 잘 알게 하기', 'Écrire un guide du projet pour que Claude le connaisse mieux', 'Escribir una guía del proyecto para que Claude lo conozca mejor'),
    ('goal', 'Set a goal and keep going until it’s met; add the goal', '定个目标，没达到就一直做；后面写目标', '目標を決め、達成するまで続ける。目標を後に書きます', '목표를 정하고 이룰 때까지 계속. 목표를 뒤에 쓰세요', 'Fixer un but et continuer jusqu’à l’atteindre ; ajoutez le but', 'Fijar una meta y seguir hasta cumplirla; agrega la meta'),
    ('loop', 'Repeat something on a schedule; add how often and what', '隔一段时间重复做一件事；后面写多久一次、做什么', '一定の間隔でくり返す。間隔と内容を後に書きます', '일정 간격으로 반복. 간격과 할 일을 뒤에 쓰세요', 'Répéter une action à intervalle ; ajoutez la fréquence et quoi', 'Repetir algo cada cierto tiempo; agrega cada cuánto y qué'),
    ('schedule', 'Have Claude in the cloud do things on a schedule', '定时让云上的 Claude 去做事', 'クラウドの Claude に決まった時間に作業させる', '클라우드의 Claude가 정해진 시간에 일하게 하기', 'Faire travailler Claude dans le cloud à heure fixe', 'Que Claude en la nube haga cosas a una hora fija'),
    ('batch', 'Split a big job into many parts done at once; add the job', '把一件大活拆开，很多份同时做；后面写要做什么', '大きな作業を分けて同時に進める。内容を後に書きます', '큰 작업을 나눠 동시에 진행. 할 일을 뒤에 쓰세요', 'Découper un gros travail en parties menées en même temps ; ajoutez lequel', 'Dividir un trabajo grande en partes a la vez; agrega cuál'),
    ('deep-research', 'Search the web and write a report with sources', '上网查资料，写一份带出处的报告', 'ネットで調べ、出典つきのレポートを書く', '웹에서 조사해 출처가 있는 보고서 작성', 'Chercher sur le web et rédiger un rapport sourcé', 'Buscar en la web y escribir un informe con fuentes'),
    ('debug', 'Keep a detailed log and help find what’s wrong', '记下更详细的过程，帮你查问题出在哪', '詳しい記録を取り、問題の原因探しを手伝う', '자세한 기록을 남기고 문제 원인 찾기를 도와요', 'Tenir un journal détaillé et chercher le problème', 'Llevar un registro detallado y buscar el fallo'),
    ('doctor', 'Check Claude Code’s setup and fix problems', '检查 Claude Code 装得对不对，有问题帮你修', 'Claude Code の入り方を確認し、問題があれば直す', 'Claude Code 설치 상태를 점검하고 문제를 고쳐요', 'Vérifier l’installation de Claude Code et réparer', 'Revisar la instalación de Claude Code y arreglar fallos'),
    ('fast', 'Turn fast mode on or off', '打开或关掉快速模式', '高速モードをオン・オフする', '빠른 모드 켜기·끄기', 'Activer ou couper le mode rapide', 'Activar o quitar el modo rápido'),
    ('effort', 'Change how hard it thinks; add the level', '换思考深度，后面写档位', '思考の深さを変える。段階を後に書きます', '생각 깊이 바꾸기. 단계를 뒤에 쓰세요', 'Changer le niveau de réflexion ; ajoutez le niveau', 'Cambiar cuánto piensa; agrega el nivel'),
    ('model', 'Change the model; add its name', '换模型，后面写模型名', 'モデルを変える。モデル名を後に書きます', '모델 바꾸기. 모델 이름을 뒤에 쓰세요', 'Changer de modèle ; ajoutez son nom', 'Cambiar de modelo; agrega su nombre'),
    ('mcp', 'See the outside services connected and reconnect them', '看接上的外部服务，断了可以重新连上', 'つないだ外部サービスを見て、切れたらつなぎ直す', '연결된 외부 서비스 보기, 끊기면 다시 연결', 'Voir les services externes connectés et les reconnecter', 'Ver los servicios externos conectados y reconectarlos'),
    ('config', 'Change a setting; add “name=value”', '改一项设置，后面写「名字=值」', '設定を一つ変える。「名前=値」を後に書きます', '설정 하나 바꾸기. 「이름=값」을 뒤에 쓰세요', 'Changer un réglage ; ajoutez « nom=valeur »', 'Cambiar un ajuste; agrega “nombre=valor”'),
    ('autocompact', 'Set how full memory gets before it’s shortened', '设记忆满到多少时自动压短', '記憶がどこまで埋まったら自動でまとめるか決める', '기억이 얼마나 차면 자동으로 줄일지 정하기', 'Choisir à quel remplissage la mémoire est résumée', 'Elegir cuándo se resume la memoria sola'),
    ('output-style', 'Change the style of the answers', '换回答的风格', '答え方のスタイルを変える', '답변 스타일 바꾸기', 'Changer le style des réponses', 'Cambiar el estilo de las respuestas'),
    ('design', 'Make a design; add what it’s for', '做一份设计稿，后面写要做什么', 'デザインを作る。内容を後に書きます', '디자인 만들기. 내용을 뒤에 쓰세요', 'Créer une maquette ; ajoutez le sujet', 'Crear un diseño; agrega de qué'),
    ('slides', 'Make a slide deck; add what it’s about', '做一份幻灯片，后面写讲什么', 'スライドを作る。テーマを後に書きます', '슬라이드 만들기. 주제를 뒤에 쓰세요', 'Créer des diapos ; ajoutez le sujet', 'Crear unas diapositivas; agrega el tema'),
    ('insights', 'A report on how you’ve been using Claude Code', '分析你最近怎么用 Claude Code，出一份报告', '最近の Claude Code の使い方をまとめたレポート', '최근 Claude Code 사용 방식을 분석한 보고서', 'Un rapport sur votre usage de Claude Code', 'Un informe sobre cómo usas Claude Code'),
    ('ultrareview', 'A thorough cloud check of the changes for mistakes; costs extra', '在云上仔细找一遍改动里的错，要另外花钱', 'クラウドで変更の誤りを念入りに探す。別に料金がかかります', '클라우드에서 변경의 오류를 꼼꼼히 찾기. 비용이 따로 들어요', 'Une vérification poussée dans le cloud ; payant en plus', 'Una revisión a fondo en la nube; cuesta aparte'),
]

ROWS = [('slashCmd.' + d[0],) + d[1:] for d in DESC]
ROWS += [
    # the list shows at most this many rows without scrolling in a small box; a line below says how many more
    ('slash.more %lld', '%lld more — keep typing to find them', '还有 %lld 个，接着打字就能找到', 'ほかに %lld 個。続けて入力すると見つかります', '%lld개 더 있어요. 계속 입력하면 찾을 수 있어요', 'Encore %lld — continuez à taper pour les trouver', '%lld más: sigue escribiendo para encontrarlos'),
]
