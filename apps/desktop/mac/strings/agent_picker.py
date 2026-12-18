"""新任务页的「帮手」和「用 Chrome」，和手机同一套字（apps/mobile 语言文件的 agent.*、newtask.chrome*）。
帮手的名字照 Claude Code 原样不翻；自带的 7 个写一句说明，别的只写名字。
帮手卡的「更多」「收起」「可以选：…」，Chrome 卡下面那句例子。"""
ROWS = [
    ('agent.title', 'Helper', '帮手', 'ヘルパー', '도우미', 'Assistant', 'Ayudante'),
    ('agent.none', 'None', '不指定', '指定しない', '지정 안 함', 'Aucun', 'Ninguno'),
    ('agent.noneShort', 'No helper', '不指定帮手', 'ヘルパーなし', '도우미 없음', 'Sans assistant', 'Sin ayudante'),
    ('agent.noneDesc', 'Works as usual', '照平常那样做', 'いつもどおりに進めます', '평소처럼 진행합니다', 'Travaille comme d’habitude', 'Trabaja como siempre'),
    ('agent.note', 'Which helper does this task. Picked only when starting a new task', '让哪个帮手来做这件任务。只在开新任务时选', 'このタスクをどのヘルパーに任せるか。新しいタスクを始めるときだけ選べます', '이 작업을 어느 도우미에게 맡길지. 새 작업을 시작할 때만 고를 수 있습니다', 'Quel assistant fait cette tâche. Se choisit seulement au lancement d’une nouvelle tâche', 'Qué ayudante hace esta tarea. Solo se elige al empezar una tarea nueva'),
    ('agent.desc.claude', 'Takes anything; used when no other helper fits', '什么事都接，没有更合适的帮手时用它', '何でも引き受けます。ほかに合うヘルパーがないときに', '무엇이든 맡습니다. 더 맞는 도우미가 없을 때', 'Prend tout ; quand aucun autre assistant ne convient', 'Acepta cualquier cosa; cuando ningún otro ayudante encaja'),
    ('agent.desc.claude-code-guide', 'Answers how to use Claude Code and build with Claude', '回答 Claude Code 怎么用、怎么用 Claude 做开发', 'Claude Code の使い方や Claude での開発について答えます', 'Claude Code 사용법과 Claude로 개발하는 법을 답합니다', 'Répond sur l’usage de Claude Code et le développement avec Claude', 'Responde cómo usar Claude Code y desarrollar con Claude'),
    ('agent.desc.Explore', 'Only looks, never changes; finds things in the code fast', '只看不改，很快在代码里找到东西', '見るだけで変更しません。コードの中をすばやく探します', '보기만 하고 바꾸지 않습니다. 코드에서 빠르게 찾습니다', 'Regarde sans rien modifier ; trouve vite dans le code', 'Solo mira, no cambia nada; encuentra rápido en el código'),
    ('agent.desc.general-purpose', 'Research, finding code and jobs that take several steps', '查资料、找代码、要好几步的事都能做', '調べもの、コード探し、何段階もある作業をします', '자료 조사, 코드 찾기, 여러 단계가 필요한 일을 합니다', 'Recherches, code à trouver et travaux en plusieurs étapes', 'Investiga, busca código y hace trabajos de varios pasos'),
    ('agent.desc.Plan', 'Only looks, never changes; works out how and writes a plan', '只看不改，想清楚怎么做，写出计划', '見るだけで変更しません。進め方を考えて計画を書きます', '보기만 하고 바꾸지 않습니다. 방법을 정리해 계획을 씁니다', 'Regarde sans rien modifier ; réfléchit et écrit un plan', 'Solo mira, no cambia nada; piensa cómo y escribe un plan'),
    ('agent.desc.statusline-setup', 'Sets up the status line at the bottom of Claude Code', '设置 Claude Code 底下那行状态', 'Claude Code の下にあるステータス行を設定します', 'Claude Code 아래쪽 상태 줄을 설정합니다', 'Règle la ligne d’état en bas de Claude Code', 'Configura la línea de estado de abajo en Claude Code'),
    ('agent.desc.web-fetch', 'Opens web pages and tells you what they say', '打开网页读内容，回来告诉你', 'Web ページを開いて内容を伝えます', '웹 페이지를 열어 내용을 알려 줍니다', 'Ouvre des pages web et vous dit ce qu’elles contiennent', 'Abre páginas web y te cuenta lo que dicen'),
    ('agent.more', 'More', '更多', 'もっと見る', '더 보기', 'Plus', 'Más'),
    ('agent.fold', 'Less', '收起', '閉じる', '접기', 'Moins', 'Menos'),
    ('agent.canPick %@', 'Available: %@', '可以选：%@', '選べるもの：%@', '고를 수 있음: %@', 'Disponibles : %@', 'Disponibles: %@'),
    ('new.chrome', 'Use Chrome', '用 Chrome', 'Chrome を使う', 'Chrome 사용', 'Utiliser Chrome', 'Usar Chrome'),
    ('new.chromeNote', 'When on, this task can use Chrome on your computer, including sites you’re signed in to', '打开后，这件任务能操作你电脑上的 Chrome，用你登录过的网站', 'オンにすると、このタスクはパソコンの Chrome を操作でき、ログイン済みのサイトも使えます', '켜면 이 작업이 컴퓨터의 Chrome을 조작하고, 로그인해 둔 사이트도 씁니다', 'Activé, cette tâche peut utiliser Chrome sur votre ordinateur, y compris les sites où vous êtes connecté', 'Si está activado, esta tarea puede usar Chrome en tu computadora, incluidos los sitios donde iniciaste sesión'),
    ('new.chromeExample', 'For example: check data in an admin page you sign in to, fill in a web form, or look at errors on a page.', '比如打开要登录的后台查数据、在网页上填表、看页面上的报错。', 'たとえば、ログインが必要な管理画面でデータを見る、Web のフォームに入力する、ページのエラーを確認する。', '예: 로그인해야 하는 관리 페이지에서 데이터 확인, 웹 양식 작성, 페이지 오류 보기.', 'Par exemple : consulter des données dans une console où il faut se connecter, remplir un formulaire web ou voir les erreurs d’une page.', 'Por ejemplo: revisar datos en un panel donde hay que iniciar sesión, llenar un formulario web o ver los errores de una página.'),
]
