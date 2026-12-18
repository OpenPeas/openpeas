# Shared wording (ItemHead.swift):
# times that say what they are, line counts, usage in 万 / 亿 (Chinese units), a command’s steps joined into one line.
# Each row: key, then en, zh-Hans, ja, ko, fr, es.
ROWS = [
    ('time.justNow', 'just now', '刚刚', 'たった今', '방금', 'à l’instant', 'hace un momento'),
    ('lines.add %lld', '%lld lines added', '加 %lld 行', '%lld 行追加', '%lld줄 추가', '%lld lignes ajoutées', '%lld líneas agregadas'),
    ('lines.del %lld', '%lld lines removed', '删 %lld 行', '%lld 行削除', '%lld줄 삭제', '%lld lignes supprimées', '%lld líneas quitadas'),
    ('usage.n %@', '%@ used', '用量 %@', '使用量 %@', '사용량 %@', '%@ utilisés', '%@ usados'),
    ('explain.join', '; ', '；', '、', ', ', ' ; ', '; '),
    ('explain.joinMore %lld', '; %lld more steps', '；还有 %lld 步', '、ほか%lldステップ', ', 그 외 %lld단계', ' ; %lld étapes de plus', '; %lld pasos más'),
]
