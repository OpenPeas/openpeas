# After a new task is sent, the page is the full conversation page right away: while it is still starting there is a compose box too,
# and more text written is queued and handed over in order once it is open; the stop button on the right means not starting it. Same thing as on the phone (detail.openingLater, detail.openingQueued).
ROWS = [
    ('new.openingQueued', 'Goes to it as soon as the computer has opened this task', '电脑开好这个任务就交给它', 'コンピュータがこのタスクを開いたら渡します', '컴퓨터가 이 작업을 열면 바로 전달합니다', 'Transmis dès que l’ordinateur aura ouvert cette tâche', 'Se entrega en cuanto la computadora abra esta tarea'),
    ('new.openingNotSent', 'Not sent', '没送到', '届いていません', '전달되지 않음', 'Non envoyé', 'No enviado'),
    ('new.openingLater', 'Available once the computer has opened this task', '电脑开好这个任务后才能用', 'コンピュータがこのタスクを開いてから使えます', '컴퓨터가 이 작업을 연 뒤에 사용할 수 있습니다', 'Disponible une fois la tâche ouverte par l’ordinateur', 'Disponible cuando la computadora haya abierto esta tarea'),
    ('new.openingStopHelp', 'Don’t open this task. Go back and keep editing; your words and pictures are kept.', '不开这个任务了，回去接着改；写的字和图都在', 'このタスクを開かずに戻って編集します。書いた内容と画像は残ります', '이 작업을 열지 않고 돌아가 계속 수정합니다. 쓴 내용과 이미지는 그대로 있습니다', 'Ne pas ouvrir cette tâche et revenir la modifier ; votre texte et vos images sont conservés.', 'No abrir esta tarea y volver a editarla; tu texto y tus imágenes se conservan.'),
]
