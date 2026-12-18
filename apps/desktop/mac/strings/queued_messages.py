# What you send while a task is busy (phone and Mac together): the message stays where it was sent,
# with a line of light grey small text below it, shown only when it has really not been handed to the window yet; the last sentence has a tappable “Send now”. Replaces the thin strip above the compose box
# (queue.* in the old queue1208.py) and “Stop and say it first” (receipt.stopFirst in phone_follow_wording.py, receipt.stopAsked in background_work_rows.py).
# Each row: key, then en, zh-Hans, ja, ko, fr, es.
ROWS = [
    # the light line under the bubble (formerly “The computer got it · it will hand it over when this round is done”)
    ('receipt.pcGot', 'It’ll read this once it finishes what it’s on', '它忙完手头的就看这句', 'いまの作業が終わったら読みます', '하던 일을 마치면 이 말을 봅니다', 'Il lira ceci dès qu’il aura fini ce qu’il fait', 'Lo leerá en cuanto termine lo que está haciendo'),
    # when the window is closed or collapsed there is no tappable text (formerly “The computer got it · it will hand it over when the window is back”)
    ('receipt.pcGotAway', 'It’ll read this when the window is back', '窗口回来就看这句', 'ウインドウが戻ったら読みます', '창이 돌아오면 이 말을 봅니다', 'Il lira ceci quand la fenêtre reviendra', 'Lo leerá cuando vuelva la ventana'),
    # when a message typed in the window is waiting: the same light line, with no tappable text (formerly orange “Queued: it will read this when this round is done”)
    ('receipt.queued', 'It’ll read this once it finishes what it’s on', '它忙完手头的就看这句', 'いまの作業が終わったら読みます', '하던 일을 마치면 이 말을 봅니다', 'Il lira ceci dès qu’il aura fini ce qu’il fait', 'Lo leerá en cuanto termine lo que está haciendo'),
    # only after the last sentence, accent colour, text not a button
    ('receipt.sendNow', 'Send now', '马上发', '今すぐ送る', '지금 보내기', 'Envoyer maintenant', 'Enviar ahora'),
    # when tapped it changes to this line on the spot, no spinner, no confirmation
    ('receipt.sendNowAsked', 'Asked it to stop what it’s on. It’ll read this now', '已让它停下手头的，这就看这句', 'いまの作業を止めました。すぐ読みます', '하던 일을 멈추게 했습니다. 바로 봅니다', 'Arrêt demandé. Il lit ceci tout de suite', 'Le pedimos que se detenga. Lo lee ahora mismo'),
]
