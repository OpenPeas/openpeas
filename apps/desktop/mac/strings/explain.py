# Run-command cards in plain words: the impact
# line, the steps the core reads out of a command (crates/ledger/src/explain.rs, keys `k`), the
# raw-command toggle and the “Explain” button. Each row: key, then en, zh-Hans, ja, ko, fr, es.
#
# The phone shows the same sentences: `python3 apps/desktop/mac/strings/explain.py` writes them into
# apps/mobile/src/i18n/locales/*.json under `pane.explain` (`{x}` becomes `{{x}}` there, `%@` here;
# step keys there use `-` for `.`, as i18next reads dots as nesting and `_other` as a plural).
# Edit them here, then run it; a step with `{x}` must get an `x` from the core and one without must not.

IMPACT = [
    ('read', 'Only looks, changes nothing', '只看不改，不会动任何东西', '見るだけで、何も変えません', '보기만 하고 아무것도 바꾸지 않아요', 'Regarde seulement, ne change rien', 'Solo mira, no cambia nada'),
    ('local', 'Changes files on this computer, uploads nothing', '会改这台电脑上的文件，不上传', 'このコンピュータのファイルを変えます（アップロードなし）', '이 컴퓨터의 파일을 바꿔요(업로드 없음)', 'Modifie des fichiers sur cet ordinateur, sans rien envoyer', 'Cambia archivos en esta computadora, no sube nada'),
    ('remote', 'Sends to the internet or a server others may see', '会发到网上或服务器，别人可能看得到', 'ネットやサーバーに送ります（他の人が見られることも）', '인터넷이나 서버로 보내요(다른 사람이 볼 수 있어요)', 'Envoie sur internet ou un serveur que d’autres peuvent voir', 'Envía a internet o a un servidor que otros pueden ver'),
    ('delete', 'Deletes or overwrites things that may not come back', '会删除或覆盖东西，可能找不回来', '削除・上書きします（元に戻せないことも）', '삭제하거나 덮어써요(되돌릴 수 없을 수도 있어요)', 'Supprime ou écrase des choses, peut-être sans retour', 'Borra o sobrescribe cosas que quizá no vuelvan'),
    ('unknown', 'Couldn’t read this command; check it before deciding', '没认出这条命令，先看原文再定', 'このコマンドは読み取れませんでした。原文を見てから決めてください', '이 명령은 읽지 못했어요. 원문을 보고 정하세요', 'Commande non reconnue ; vérifiez-la avant de décider', 'No se pudo leer este comando; revísalo antes de decidir'),
]

STEPS = [
    ('cd', 'Go into the {x} folder', '进入 {x} 文件夹', '{x} フォルダに移動', '{x} 폴더로 이동', 'Aller dans le dossier {x}', 'Entrar en la carpeta {x}'),
    ('list', 'List files', '列出文件', 'ファイルを一覧表示', '파일 목록 보기', 'Lister les fichiers', 'Listar archivos'),
    ('read', 'Read file contents', '查看文件内容', 'ファイルの中身を見る', '파일 내용 보기', 'Lire le contenu de fichiers', 'Ver el contenido de archivos'),
    ('search', 'Search inside files', '在文件里搜索', 'ファイルの中を検索', '파일 안에서 검색', 'Chercher dans les fichiers', 'Buscar dentro de archivos'),
    ('info', 'Look up computer or program info', '查看电脑或程序的信息', 'コンピュータやプログラムの情報を見る', '컴퓨터나 프로그램 정보 보기', 'Consulter des infos sur l’ordinateur ou un programme', 'Consultar información de la computadora o de un programa'),
    ('git.status', 'Check for changes not recorded yet', '看看有没有还没记下的改动', 'まだ記録していない変更を確認', '아직 기록 안 한 변경 확인', 'Vérifier les modifications pas encore consignées', 'Ver si hay cambios sin registrar'),
    ('git.diff', 'See what changed', '看改了哪些地方', 'どこが変わったか見る', '무엇이 바뀌었는지 보기', 'Voir ce qui a changé', 'Ver qué cambió'),
    ('git.log', 'Look at the recorded steps', '看记下过的每一步', '記録した手順を見る', '기록한 단계 보기', 'Voir les étapes consignées', 'Ver los pasos registrados'),
    ('git.root', 'Find the project’s top folder', '找到这个项目的根文件夹', 'このプロジェクトの一番上のフォルダを調べる', '이 프로젝트의 최상위 폴더 찾기', 'Trouver le dossier racine du projet', 'Buscar la carpeta raíz del proyecto'),
    ('git.files', 'List the recorded files', '列出记下的文件', '記録しているファイルを一覧表示', '기록된 파일 목록 보기', 'Lister les fichiers consignés', 'Listar los archivos registrados'),
    ('git.fetch', 'Download the latest version history (files not changed yet)', '从网上取最新的版本记录（还不改文件）', 'ネットから最新のバージョン履歴を取得（ファイルはまだ変えない）', '인터넷에서 최신 버전 기록 받기(파일은 아직 안 바뀜)', 'Télécharger le dernier historique des versions (sans toucher aux fichiers)', 'Bajar el historial de versiones más reciente (sin cambiar archivos)'),
    ('git.pull', 'Download the latest changes and add them in', '从网上取最新的改动并放进来', 'ネットから最新の変更を取得して取り込む', '인터넷에서 최신 변경을 받아 넣기', 'Télécharger les dernières modifications et les ajouter', 'Bajar los últimos cambios y agregarlos'),
    ('git.merge', 'Merge the changes from version {x} into this one', '把版本 {x} 的改动合并到现在这个版本', 'バージョン {x} の変更を今のバージョンにマージする', '버전 {x}의 변경을 지금 버전에 병합하기', 'Fusionner les modifications de la version {x} dans celle-ci', 'Fusionar los cambios de la versión {x} en esta'),
    ('git.mergeAbort', 'Stop merging and go back to how it was', '不合并了，回到合并之前的样子', 'マージをやめて元に戻す', '병합을 그만두고 이전으로 되돌리기', 'Arrêter la fusion et revenir à l’état d’avant', 'Dejar de fusionar y volver a como estaba'),
    ('git.rebase', 'Move this version’s recorded steps to come after {x}', '把这个版本记下的几步挪到 {x} 后面重新排一遍', 'このバージョンで記録した手順を {x} の後ろに並べ直す', '이 버전에서 기록한 단계를 {x} 뒤로 다시 쌓기', 'Replacer les étapes consignées de cette version après {x}', 'Mover los pasos registrados de esta versión para que vayan después de {x}'),
    ('git.add', 'Pick the changes to record next', '把改动挑出来，准备下一步记下', '次に記録する変更を選ぶ', '다음에 기록할 변경 고르기', 'Choisir les modifications à consigner ensuite', 'Elegir los cambios que se registrarán a continuación'),
    ('git.commit', 'Record the changes as a step you can go back to (only on this computer)', '把改动记下来，以后能退回到这一步（只记在这台电脑上）', '変更を 1 つの手順として記録し、あとでここに戻れるようにする（このコンピュータだけ）', '변경을 한 단계로 기록해 나중에 여기로 되돌아올 수 있게 하기(이 컴퓨터에서만)', 'Consigner les modifications comme une étape où revenir plus tard (sur cet ordinateur seulement)', 'Registrar los cambios como un paso al que volver más tarde (solo en esta computadora)'),
    ('git.push', 'Upload it where others may see it', '传到网上，别人可能看得到', 'ネットにアップロード（他の人も見られることがある）', '인터넷에 올리기(다른 사람이 볼 수 있음)', 'Envoyer en ligne, où d’autres peuvent le voir', 'Subirlo a internet, donde otros pueden verlo'),
    ('git.pushForce', 'Force-upload, overwriting what’s online', '强制传到网上，会盖掉网上原有的记录', '強制アップロード（ネット上の記録を上書き）', '강제로 올리기(온라인 기록을 덮어씀)', 'Envoi forcé qui écrase ce qui est en ligne', 'Subida forzada que sobrescribe lo que hay en línea'),
    ('git.switch', 'Switch to version {x}', '换到版本 {x}', 'バージョン {x} に切り替え', '버전 {x}(으)로 전환', 'Passer à la version {x}', 'Cambiar a la versión {x}'),
    ('git.newBranch', 'Create version {x}', '新建版本 {x}', 'バージョン {x} を作る', '버전 {x} 만들기', 'Créer la version {x}', 'Crear la versión {x}'),
    ('git.deleteBranch', 'Delete version {x}', '删除版本 {x}', 'バージョン {x} を削除', '버전 {x} 삭제', 'Supprimer la version {x}', 'Borrar la versión {x}'),
    ('git.resetHard', 'Throw away changes not recorded yet and go back', '丢掉还没记下的改动，退回到之前的状态', 'まだ記録していない変更を捨てて前の状態に戻す', '기록 안 한 변경을 버리고 이전 상태로 되돌리기', 'Jeter les modifications pas encore consignées et revenir en arrière', 'Descartar los cambios sin registrar y volver atrás'),
    ('git.reset', 'Undo recorded steps but keep the changes', '撤掉记下的几步，改动留着', '記録した手順を取り消す（変更は残す）', '기록한 단계 취소(변경은 유지)', 'Annuler des étapes consignées en gardant les modifications', 'Deshacer pasos registrados pero conservar los cambios'),
    ('git.restore', 'Put files back as they were, dropping their changes', '把文件恢复原样，丢掉对它的改动', 'ファイルを元に戻して変更を捨てる', '파일을 원래대로 되돌리고 변경 버리기', 'Remettre des fichiers comme avant, sans leurs modifications', 'Dejar archivos como estaban, descartando sus cambios'),
    ('git.clean', 'Delete new files not in the version history yet', '删掉还没进版本记录的新文件', 'バージョン履歴にまだない新しいファイルを削除', '버전 기록에 아직 없는 새 파일 삭제', 'Supprimer les nouveaux fichiers absents de l’historique', 'Borrar archivos nuevos que aún no están en el historial'),
    ('git.stash', 'Put the changes aside for now', '把改动先收起来', '変更をいったんしまう', '변경을 잠시 치워 두기', 'Mettre les modifications de côté', 'Guardar los cambios aparte por ahora'),
    ('git.stashPop', 'Bring back the changes put aside', '把收起来的改动拿回来', 'しまった変更を戻す', '치워 둔 변경 되돌리기', 'Récupérer les modifications mises de côté', 'Recuperar los cambios guardados aparte'),
    ('git.worktree', 'Set up or tidy a separate working folder', '新开或整理一个单独的工作文件夹', '別の作業フォルダを作る・整理する', '별도 작업 폴더 만들기·정리', 'Créer ou ranger un dossier de travail séparé', 'Crear u ordenar una carpeta de trabajo aparte'),
    ('git.clone', 'Download a folder with its version history', '从网上下载一个带版本记录的文件夹', 'バージョン履歴つきのフォルダをダウンロード', '버전 기록이 있는 폴더 내려받기', 'Télécharger un dossier avec son historique des versions', 'Descargar una carpeta con su historial de versiones'),
    ('git.tag', 'Tag version {x}', '打版本标记 {x}', 'バージョン {x} の印を付ける', '버전 {x} 표시 달기', 'Marquer la version {x}', 'Marcar la versión {x}'),
    ('git.cherryPick', 'Copy one recorded step over from elsewhere', '把别处记下的一步拿过来', '別の場所で記録した手順を 1 つ持ってくる', '다른 곳에서 기록한 단계 하나 가져오기', 'Reprendre une étape consignée ailleurs', 'Traer un paso registrado en otro lugar'),
    ('git.revert', 'Undo an earlier step by recording a new one', '再记下一步，抵消之前的一步', '新しく手順を 1 つ記録して前の手順を打ち消す', '새 단계를 기록해 이전 단계 되돌리기', 'Annuler une étape précédente en en consignant une nouvelle', 'Deshacer un paso anterior registrando uno nuevo'),
    ('git.conflicts', 'List files where both sides changed the same spot', '列出两边改到同一处、要人挑的文件', '両方が同じ箇所を変えたファイルを一覧', '양쪽이 같은 곳을 바꾼 파일 목록 보기', 'Lister les fichiers où les deux côtés ont modifié le même endroit', 'Listar archivos donde ambos lados cambiaron el mismo lugar'),
    ('git.other', 'Other version history step: {x}', '其他版本记录操作：{x}', 'その他のバージョン履歴の操作：{x}', '기타 버전 기록 작업: {x}', 'Autre opération sur l’historique : {x}', 'Otra operación del historial: {x}'),
    ('gh.read', 'Look things up on GitHub', '在 GitHub 上查看信息', 'GitHub で情報を見る', 'GitHub에서 정보 보기', 'Consulter GitHub', 'Consultar GitHub'),
    ('gh.write', 'Create or change something on GitHub that others can see', '在 GitHub 上建或改东西（别人看得到）', 'GitHub で何かを作る・変える（他の人も見られる）', 'GitHub에서 무언가 만들거나 바꾸기(다른 사람도 봄)', 'Créer ou modifier quelque chose sur GitHub, visible par d’autres', 'Crear o cambiar algo en GitHub que otros pueden ver'),
    ('mkdir', 'Create folder {x}', '新建文件夹 {x}', 'フォルダ {x} を作る', '{x} 폴더 만들기', 'Créer le dossier {x}', 'Crear la carpeta {x}'),
    ('copy', 'Copy files', '复制文件', 'ファイルをコピー', '파일 복사', 'Copier des fichiers', 'Copiar archivos'),
    ('move', 'Move or rename files', '移动或改名文件', 'ファイルを移動・名前変更', '파일 이동·이름 바꾸기', 'Déplacer ou renommer des fichiers', 'Mover o renombrar archivos'),
    ('delete', 'Delete {x}', '删除 {x}', '{x} を削除', '{x} 삭제', 'Supprimer {x}', 'Borrar {x}'),
    ('deleteBuilt', 'Delete {x}, which can be downloaded or built again', '删掉能重新生成的 {x}（下载的依赖或编译出来的文件）', '作り直せる {x} を削除（ダウンロードした依存やビルド結果）', '다시 만들 수 있는 {x} 삭제(내려받은 의존성이나 빌드 결과)', 'Supprimer {x}, qui peut être retéléchargé ou recompilé', 'Borrar {x}, que se puede volver a descargar o compilar'),
    ('write', 'Write to file {x}', '写入文件 {x}', 'ファイル {x} に書き込む', '{x} 파일에 쓰기', 'Écrire dans le fichier {x}', 'Escribir en el archivo {x}'),
    ('edit', 'Edit file contents in place', '直接改文件里的内容', 'ファイルの中身を直接書き換える', '파일 내용을 직접 고치기', 'Modifier directement le contenu de fichiers', 'Editar directamente el contenido de archivos'),
    ('chmod', 'Change file permissions', '改文件的权限', 'ファイルの権限を変える', '파일 권한 바꾸기', 'Changer les droits de fichiers', 'Cambiar permisos de archivos'),
    ('pkg.install', 'Install the project’s dependencies (downloads from the internet)', '安装项目要用的依赖（从网上下载）', 'プロジェクトの依存をインストール（ネットから取得）', '프로젝트 의존성 설치(인터넷에서 받음)', 'Installer les dépendances du projet (téléchargement)', 'Instalar las dependencias del proyecto (se descargan de internet)'),
    ('pkg.add', 'Add package {x} to the project', '给项目装新的包 {x}', 'パッケージ {x} を追加', '{x} 패키지 추가', 'Ajouter le paquet {x} au projet', 'Agregar el paquete {x} al proyecto'),
    ('sys.install', 'Install {x} on this computer', '给这台电脑装软件 {x}', 'このコンピュータに {x} をインストール', '이 컴퓨터에 {x} 설치', 'Installer {x} sur cet ordinateur', 'Instalar {x} en esta computadora'),
    ('test', 'Run the tests', '跑测试', 'テストを実行', '테스트 실행', 'Lancer les tests', 'Ejecutar las pruebas'),
    ('build', 'Build the project', '编译打包', 'ビルドする', '빌드하기', 'Compiler le projet', 'Compilar el proyecto'),
    ('script', 'Run the project’s {x} script', '跑项目里的命令 {x}', 'プロジェクトのスクリプト {x} を実行', '프로젝트 스크립트 {x} 실행', 'Lancer le script {x} du projet', 'Ejecutar el script {x} del proyecto'),
    ('program', 'Run the program {x}', '运行程序 {x}', 'プログラム {x} を実行', '{x} 프로그램 실행', 'Lancer le programme {x}', 'Ejecutar el programa {x}'),
    ('inline', 'Run a small one-off script', '运行一段临时写的小程序', 'その場で書いた小さなプログラムを実行', '즉석에서 쓴 작은 프로그램 실행', 'Lancer un petit script ponctuel', 'Ejecutar un pequeño script puntual'),
    ('server', 'Start a local server', '启动一个本地服务', 'ローカルサーバーを起動', '로컬 서버 시작', 'Démarrer un serveur local', 'Iniciar un servidor local'),
    ('download', 'Download from {x}', '从 {x} 下载东西', '{x} からダウンロード', '{x}에서 내려받기', 'Télécharger depuis {x}', 'Descargar de {x}'),
    ('send', 'Send data to {x}', '往 {x} 发送数据', '{x} にデータを送る', '{x}(으)로 데이터 보내기', 'Envoyer des données à {x}', 'Enviar datos a {x}'),
    ('remote', 'Connect to another computer, {x}', '连到另一台电脑 {x}', '別のコンピュータ {x} に接続', '다른 컴퓨터 {x}에 연결', 'Se connecter à un autre ordinateur, {x}', 'Conectarse a otra computadora, {x}'),
    ('publish', 'Publish it for others to use', '发布出去，别人能用到', '公開して他の人も使えるようにする', '공개해서 다른 사람이 쓰게 하기', 'Publier pour que d’autres l’utilisent', 'Publicarlo para que otros lo usen'),
    ('kill', 'Stop programs that are running', '结束正在运行的程序', '実行中のプログラムを止める', '실행 중인 프로그램 종료', 'Arrêter des programmes en cours', 'Detener programas en ejecución'),
    ('open', 'Open {x}', '打开 {x}', '{x} を開く', '{x} 열기', 'Ouvrir {x}', 'Abrir {x}'),
    ('admin', 'Run with administrator rights', '用管理员权限运行', '管理者権限で実行', '관리자 권한으로 실행', 'Exécuter avec les droits administrateur', 'Ejecutar con permisos de administrador'),
    ('wait', 'Wait a moment', '等一会儿', '少し待つ', '잠시 기다리기', 'Attendre un peu', 'Esperar un momento'),
    ('docker', 'Work with Docker containers', '操作 Docker 容器', 'Docker コンテナを操作', 'Docker 컨테이너 다루기', 'Manipuler des conteneurs Docker', 'Manejar contenedores Docker'),
    ('other', 'Run {x}', '运行 {x}', '{x} を実行', '{x} 실행', 'Lancer {x}', 'Ejecutar {x}'),
]

# The rest of the card: the heading over the steps, one step, what was left out, the raw command,
# the button and the log line.
UI = [
    ('stepsHead', 'It will:', '会做这几步：', '次のことをします：', '다음을 해요:', 'Étapes :', 'Hará esto:'),
    ('one', 'It will: {x}', '会做：{x}', 'すること：{x}', '할 일: {x}', 'Étape : {x}', 'Hará: {x}'),
    ('more', '{n} more steps; see the command', '还有 {n} 步，看命令原文', 'ほか {n} 手順はコマンド原文で', '{n}단계 더 있어요. 명령 원문을 보세요', '{n} étapes de plus ; voir la commande', '{n} pasos más; mira el comando'),
    ('raw', 'Command', '命令原文', 'コマンド原文', '명령 원문', 'Commande', 'Comando'),
    ('button', 'Explain', '没看懂', '説明して', '설명', 'Expliquer', 'Explica'),
    ('log', 'Didn’t get it; asked the window to explain', '没看懂，让窗口再说一遍', 'わからないのでウィンドウに説明を頼んだ', '이해가 안 돼서 창에 설명을 부탁함', 'Pas compris ; explication demandée à la fenêtre', 'No se entendió; se pidió a la ventana que lo explique'),
]


def _mac(t):
    return t.replace('{x}', '%@').replace('{n}', '%lld')


def _key(prefix, k, t):
    # Mac keys carry their format, like 'mini.today %@'.
    return prefix + k + (' %@' if '{x}' in t else '') + (' %lld' if '{n}' in t else '')


ROWS = (
    [(_key('explain.impact.', r[0], r[1]),) + tuple(_mac(t) for t in r[1:]) for r in IMPACT]
    + [(_key('explain.step.', r[0], r[1]),) + tuple(_mac(t) for t in r[1:]) for r in STEPS]
    + [(_key('explain.', r[0], r[1]),) + tuple(_mac(t) for t in r[1:]) for r in UI]
)

# Steps that take an `x` (the core's explain.rs must agree; its test reads this list).
WITH_X = sorted(r[0] for r in STEPS if '{x}' in r[1])

if __name__ == '__main__':
    import json, pathlib
    loc = pathlib.Path(__file__).resolve().parents[3] / 'mobile/src/i18n/locales'
    langs = ['en', 'zh-CN', 'ja', 'ko', 'fr', 'es']
    for i, lang in enumerate(langs):
        p = loc / f'{lang}.json'
        data = json.loads(p.read_text())
        ph = lambda t: t.replace('{x}', '{{x}}').replace('{n}', '{{n}}')
        one = {k: v for k, v in data['pane'].get('explain', {}).items() if k.endswith('_one')}   # 「1 more step」, kept
        data['pane']['explain'] = {
            'impact': {r[0]: r[1 + i] for r in IMPACT},
            # i18next reads dots as nesting and `_other`/`_one` as plurals: the phone's step keys use `-`
            # (`git.fetch` → `git-fetch`).
            'step': {r[0].replace('.', '-'): ph(r[1 + i]) for r in STEPS},
            **{k: v for r in UI for k, v in [(r[0], ph(r[1 + i]))] + [(x, one[x]) for x in one if x == r[0] + '_one']},
        }
        p.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    pathlib.Path(__file__).with_name('explain_keys.txt').write_text('\n'.join(r[0] for r in STEPS) + '\n--x--\n' + '\n'.join(WITH_X) + '\n')
    print('wrote', ', '.join(langs))
