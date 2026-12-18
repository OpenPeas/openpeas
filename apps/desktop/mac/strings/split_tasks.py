# Tasks split off from another task.
# Each row: key, then en, zh-Hans, ja, ko, fr, es.
ROWS = [
    ('task.from %@', 'Split off from “%@”', '从「%@」分出来的', '「%@」から分かれたもの', '「%@」에서 나온 작업', 'Issue de « %@ »', 'Surgida de “%@”'),
    ('task.splitOff %lld', '%lld split off from here', '从这里分出去的 %lld 件', 'ここから分かれた %lld 件', '여기서 나간 작업 %lld개', '%lld issues d’ici', '%lld surgidas de aquí'),
    # on the parent’s own card: “split into N, all running / M running” (wording follows the official sidebar).
    ('task.kidsAll %lld', '%lld split off, all running', '分出 %lld 件，全部运行中', 'ここから %lld 件、すべて実行中', '나간 작업 %lld개, 모두 실행 중', '%lld issues d’ici, toutes en cours', '%lld surgidas de aquí, todas en marcha'),
    ('task.kidsSome %lld %lld', '%1$lld split off, %2$lld running', '分出 %1$lld 件，%2$lld 件运行中', 'ここから %1$lld 件、%2$lld 件が実行中', '나간 작업 %1$lld개, %2$lld개 실행 중', '%1$lld issues d’ici, %2$lld en cours', '%1$lld surgidas de aquí, %2$lld en marcha'),
]
