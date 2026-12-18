// Translations for the demo computer (demo-pc.ts), used to take multilingual App Store screenshots.
// The key is the English source sentence written in demo-pc.ts; the value is [zh-CN, ja, ko, fr, es]. With --lang, every string in
// what is sent to the phone that matches a key exactly is swapped for that language ('en' leaves the source text as it is);
// anything not in the table stays as written (check the screenshots for strings that were missed).
// Only the screens the screenshots use are covered: Pane (the main scene), the task list, task detail, Today, new task. The app does not import this file.

export const DEMO_LANGS = ['en', 'zh', 'ja', 'ko', 'fr', 'es'] as const;
export type DemoLang = (typeof DEMO_LANGS)[number];

const T: Record<string, [string, string, string, string, string]> = {
  // ---------- Task names ----------
  'Export orders as CSV': ['订单导出支持 CSV', '注文を CSV でエクスポート', '주문 CSV 내보내기', 'Export des commandes en CSV', 'Exportar pedidos a CSV'],
  'Dedupe payment webhooks': ['支付回调去重', '決済 Webhook の重複排除', '결제 웹훅 중복 제거', 'Dédoublonner les webhooks de paiement', 'Evitar webhooks de pago duplicados'],
  'Lazy-load product page images': ['商品详情页图片懒加载', '商品ページの画像を遅延読み込み', '상품 페이지 이미지 지연 로딩', 'Chargement différé des images produit', 'Carga diferida de imágenes de producto'],
  'Checkout end-to-end tests': ['结算页端到端测试', '決済ページの E2E テスト', '결제 페이지 E2E 테스트', 'Tests de bout en bout du paiement', 'Pruebas end-to-end del pago'],
  'Add push notifications': ['推送通知接入', 'プッシュ通知の導入', '푸시 알림 연동', 'Ajouter les notifications push', 'Añadir notificaciones push'],
  'Update homepage copy': ['首页文案更新', 'トップページの文言を更新', '홈페이지 문구 수정', 'Mettre à jour les textes de l’accueil', 'Actualizar los textos de la portada'],
  'Fix typo on login page': ['登录页错别字', 'ログイン画面の誤字を修正', '로그인 페이지 오타 수정', 'Corriger une coquille sur la connexion', 'Corregir errata en el inicio de sesión'],
  'Index the orders table': ['订单表加索引', '注文テーブルにインデックス', '주문 테이블 인덱스 추가', 'Indexer la table des commandes', 'Indexar la tabla de pedidos'],
  'Remove old report scripts': ['清理旧报表脚本', '古いレポートスクリプトを整理', '오래된 리포트 스크립트 정리', 'Supprimer les anciens scripts de rapport', 'Eliminar scripts de informes antiguos'],
  'Sync cart quantities': ['购物车数量同步', 'カート数量の同期', '장바구니 수량 동기화', 'Synchroniser les quantités du panier', 'Sincronizar cantidades del carrito'],
  'Homepage redesign': ['首页改版', 'トップページのリニューアル', '홈페이지 개편', 'Refonte de l’accueil', 'Rediseño de la portada'],
  'Write up design review notes': ['整理设计评审记录', 'デザインレビューのメモを整理', '디자인 리뷰 기록 정리', 'Synthèse des revues de design', 'Resumir las revisiones de diseño'],
  'Coupon expiry reminders': ['优惠券过期提醒', 'クーポン期限切れのリマインド', '쿠폰 만료 알림', 'Rappels d’expiration des coupons', 'Avisos de cupones por caducar'],
  'Upgrade to React Native 0.82': ['升级 React Native 0.82', 'React Native 0.82 に更新', 'React Native 0.82 업그레이드', 'Passer à React Native 0.82', 'Actualizar a React Native 0.82'],
  'Typo-tolerant product search': ['商品搜索支持拼音', '商品検索のあいまい一致', '상품 검색 오타 허용', 'Recherche produit tolérante aux fautes', 'Búsqueda de productos tolerante a errores'],
  'Shipment tracking on order page': ['订单详情页加物流轨迹', '注文詳細に配送状況を表示', '주문 상세에 배송 추적', 'Suivi de livraison sur la commande', 'Seguimiento del envío en el pedido'],
  'Fix refund rounding': ['修复退款金额四舍五入', '返金額の丸めを修正', '환불 금액 반올림 수정', 'Corriger l’arrondi des remboursements', 'Corregir el redondeo de reembolsos'],
  'New contact details in footer': ['页脚换新的联系方式', 'フッターの連絡先を更新', '푸터 연락처 변경', 'Nouvelles coordonnées en pied de page', 'Nuevos datos de contacto en el pie'],
  'Look into crashes in Sentry': ['查一下 Sentry 里的崩溃', 'Sentry のクラッシュを調査', 'Sentry 크래시 확인', 'Examiner les plantages dans Sentry', 'Revisar los fallos en Sentry'],
  'Move inventory sync to a queue': ['库存同步任务改成队列', '在庫同期をキューに移行', '재고 동기화를 큐로 전환', 'Passer la synchro des stocks en file', 'Pasar la sincronización de stock a una cola'],

  // ---------- Cards ----------
  'Export API integration tests': ['跑导出接口的集成测试', 'エクスポート API の結合テスト', '내보내기 API 통합 테스트', 'Tests d’intégration de l’export', 'Pruebas de integración de la exportación'],
  'Ask for push permission on first launch, or after the first order?': [
    '推送权限在第一次打开 App 时就问，还是等用户下完第一单再问？',
    'プッシュ通知の許可は初回起動時に聞きますか？それとも最初の注文のあと？',
    '푸시 권한은 앱을 처음 열 때 물을까요, 첫 주문 후에 물을까요?',
    'Demander l’autorisation des notifications au premier lancement, ou après la première commande ?',
    '¿Pedir permiso de notificaciones al abrir la app por primera vez o después del primer pedido?',
  ],
  'After the first order': ['下完第一单再问', '最初の注文のあと', '첫 주문 후에', 'Après la 1re commande', 'Tras el primer pedido'],
  'On first launch': ['打开就问', '初回起動時', '처음 열 때', 'Au premier lancement', 'Al abrir la app'],
  'Migration plan: index the orders table': ['订单表加索引的迁移方案', '注文テーブルにインデックスを追加する移行計画', '주문 테이블 인덱스 마이그레이션 계획', 'Plan de migration : indexer les commandes', 'Plan de migración: indexar pedidos'],
  'Ready to merge': ['可以合并', 'マージできます', '병합할 수 있어요', 'Prêt à fusionner', 'Lista para fusionar'],
  'Merge lazy-images into main': ['把 lazy-images 合并到 main', 'lazy-images を main にマージして', 'lazy-images를 main에 병합해 줘', 'Fusionne lazy-images dans main', 'Fusiona lazy-images en main'],
  'Release shop-web (with 2 changes)': ['发版 shop-web（带上 2 件事）', 'shop-web をリリースして（2 件を含む）', 'shop-web 릴리스해 줘 (2건 포함)', 'Publie shop-web (avec 2 changements)', 'Publica shop-web (con 2 cambios)'],
  'Add a reminded_at column to coupons': ['给优惠券表加一列 reminded_at', 'coupons に reminded_at 列を追加', '쿠폰 테이블에 reminded_at 열 추가', 'Ajouter une colonne reminded_at aux coupons', 'Añadir la columna reminded_at a cupones'],
  'The checkout test sometimes times out on Safari. Raise the timeout from 5 to 15 seconds for now?': [
    '结算页测试在 Safari 上偶尔超时，先把超时从 5 秒放宽到 15 秒吗？',
    '決済ページのテストが Safari でときどきタイムアウトします。ひとまずタイムアウトを 5 秒から 15 秒に延ばしますか？',
    '결제 테스트가 Safari에서 가끔 시간 초과됩니다. 우선 제한 시간을 5초에서 15초로 늘릴까요?',
    'Le test du paiement expire parfois sur Safari. Passer le délai de 5 à 15 secondes pour l’instant ?',
    'La prueba del pago a veces agota el tiempo en Safari. ¿Subimos el límite de 5 a 15 segundos por ahora?',
  ],
  'Raise to 15 seconds': ['放宽到 15 秒', '15 秒に延ばす', '15초로 늘리기', 'Passer à 15 secondes', 'Subir a 15 segundos'],
  'Find the cause first': ['先查原因', '先に原因を調べる', '원인부터 찾기', 'Chercher la cause d’abord', 'Buscar la causa primero'],

  // ---------- Full plan text ----------
  'Goal: the order list is queried by user and order time, and it scans the whole table today (2.3 s in production).': [
    '目标：订单列表按用户和下单时间查，现在要扫全表（线上 2.3 秒）。',
    '目的：注文一覧はユーザーと注文日時で検索していて、いまは全件スキャンになっている（本番で 2.3 秒）。',
    '목표: 주문 목록은 사용자와 주문 시각으로 조회하는데, 지금은 전체 테이블을 훑습니다(운영 환경 2.3초).',
    'Objectif : la liste des commandes est filtrée par client et date, et parcourt aujourd’hui toute la table (2,3 s en production).',
    'Objetivo: la lista de pedidos se consulta por usuario y fecha, y hoy recorre toda la tabla (2,3 s en producción).',
  ],
  '1. New migration 20261107_orders_user_created_idx: a composite index on orders(user_id, created_at DESC), built CONCURRENTLY so the table isn’t locked.': [
    '1. 新加迁移 20261107_orders_user_created_idx：在 orders(user_id, created_at DESC) 上建联合索引，用 CONCURRENTLY，不锁表。',
    '1. 移行 20261107_orders_user_created_idx を追加：orders(user_id, created_at DESC) に複合インデックスを CONCURRENTLY で作成し、テーブルをロックしない。',
    '1. 마이그레이션 20261107_orders_user_created_idx 추가: orders(user_id, created_at DESC)에 복합 인덱스를 CONCURRENTLY로 만들어 테이블을 잠그지 않습니다.',
    '1. Nouvelle migration 20261107_orders_user_created_idx : index composite sur orders(user_id, created_at DESC), créé en CONCURRENTLY pour ne pas verrouiller la table.',
    '1. Nueva migración 20261107_orders_user_created_idx: índice compuesto en orders(user_id, created_at DESC), creado con CONCURRENTLY para no bloquear la tabla.',
  ],
  '2. Update OrderRepository.listByUser to sort in the new index’s order and drop the extra ORDER BY id.': [
    '2. 改 OrderRepository.listByUser，按新索引的顺序排，去掉多余的 ORDER BY id。',
    '2. OrderRepository.listByUser を新しいインデックスの順に並べるよう変更し、余分な ORDER BY id を外す。',
    '2. OrderRepository.listByUser를 새 인덱스 순서로 정렬하도록 바꾸고, 불필요한 ORDER BY id를 뺍니다.',
    '2. Modifier OrderRepository.listByUser pour trier dans l’ordre du nouvel index et retirer le ORDER BY id superflu.',
    '2. Cambiar OrderRepository.listByUser para ordenar según el nuevo índice y quitar el ORDER BY id sobrante.',
  ],
  '3. Add a test: with 100,000 orders, listByUser uses the index (Index Scan in EXPLAIN).': [
    '3. 补一条测试：10 万条订单数据下，listByUser 用上索引（EXPLAIN 里是 Index Scan）。',
    '3. テストを追加：注文 10 万件で listByUser がインデックスを使うこと（EXPLAIN で Index Scan）。',
    '3. 테스트 추가: 주문 10만 건에서 listByUser가 인덱스를 쓰는지 확인(EXPLAIN에 Index Scan).',
    '3. Ajouter un test : avec 100 000 commandes, listByUser utilise l’index (Index Scan dans EXPLAIN).',
    '3. Añadir una prueba: con 100.000 pedidos, listByUser usa el índice (Index Scan en EXPLAIN).',
  ],
  '4. Run the migration and the rollback locally to make sure it can be undone.': [
    '4. 本地跑一遍迁移和回滚，确认能回退。',
    '4. ローカルで移行とロールバックを一度流し、元に戻せることを確認する。',
    '4. 로컬에서 마이그레이션과 롤백을 한 번 돌려 되돌릴 수 있는지 확인합니다.',
    '4. Lancer la migration et le retour arrière en local pour vérifier qu’on peut revenir en arrière.',
    '4. Ejecutar la migración y la reversión en local para confirmar que se puede deshacer.',
  ],
  'Out of scope: no schema changes, no production data touched. Before release, you confirm when the migration runs.': [
    '不做：不改表结构，不动线上数据；发版前要你确认迁移时间。',
    'やらないこと：テーブル構造は変えず、本番データにも触れない。リリース前に移行の時間を確認してもらう。',
    '하지 않는 것: 테이블 구조는 바꾸지 않고 운영 데이터도 건드리지 않습니다. 릴리스 전에 마이그레이션 시간을 확인받습니다.',
    'Hors périmètre : pas de changement de schéma, aucune donnée de production touchée. Avant la mise en ligne, vous validez l’heure de la migration.',
    'Fuera de alcance: sin cambios de esquema ni datos de producción. Antes de publicar, confirmas cuándo se ejecuta la migración.',
  ],

  // ---------- Task detail: conversation ----------
  'Add “Export CSV” to the order list. Export whatever the current filters show, up to 50,000 rows.': [
    '订单列表加一个「导出 CSV」，按当前筛选条件导出，最多 5 万行',
    '注文一覧に「CSV エクスポート」を追加して。今の絞り込み条件で、最大 5 万行まで。',
    '주문 목록에 「CSV 내보내기」를 추가해 줘. 지금 필터 조건대로, 최대 5만 행까지.',
    'Ajoute « Exporter en CSV » à la liste des commandes, selon les filtres en cours, 50 000 lignes maximum.',
    'Añade «Exportar CSV» a la lista de pedidos, con los filtros actuales y hasta 50.000 filas.',
  ],
  'OK. I’ll write ordersToCsv in src/export first, then add the /orders/export endpoint and an integration test. I’ll add a BOM so Excel opens it cleanly.': [
    '好的。我先在 src/export 里写 ordersToCsv，再给 /orders/export 加接口和集成测试。表头用中文，加 BOM，Excel 打开不会乱码。',
    'わかりました。まず src/export に ordersToCsv を書き、/orders/export のエンドポイントと結合テストを追加します。BOM を付けて Excel でも文字化けしないようにします。',
    '알겠습니다. 먼저 src/export에 ordersToCsv를 쓰고, /orders/export 엔드포인트와 통합 테스트를 추가할게요. BOM을 넣어 Excel에서도 글자가 깨지지 않게 하겠습니다.',
    'D’accord. J’écris d’abord ordersToCsv dans src/export, puis j’ajoute l’endpoint /orders/export et un test d’intégration. J’ajoute un BOM pour qu’Excel l’ouvre correctement.',
    'Vale. Primero escribo ordersToCsv en src/export y luego añado el endpoint /orders/export y una prueba de integración. Añado BOM para que Excel lo abra bien.',
  ],
  'Use two decimals for amounts for now. Over 50,000 rows, tell them to export in batches.': [
    '金额先按两位小数，导出超过 5 万行就提示分批',
    '金額はひとまず小数点以下 2 桁で。5 万行を超えたら分けてエクスポートするよう案内して。',
    '금액은 우선 소수점 두 자리로. 5만 행이 넘으면 나눠서 내보내라고 안내해 줘.',
    'Montants à deux décimales pour l’instant. Au-delà de 50 000 lignes, propose d’exporter en plusieurs fois.',
    'Importes con dos decimales por ahora. Si pasa de 50.000 filas, que avise de exportar por partes.',
  ],
  'Got it. Over 50,000 rows the endpoint returns 413 with a message. On the front end I’ll only change the message, not the styling. Running the integration tests now.': [
    '明白。超过 5 万行时接口返回 413 和提示文字，前端那边我只改提示，不动样式。现在跑一遍集成测试。',
    '了解です。5 万行を超えたら 413 と案内文を返します。フロント側は案内文だけ変えて、見た目は触りません。これから結合テストを流します。',
    '알겠습니다. 5만 행이 넘으면 413과 안내 문구를 돌려줍니다. 프런트는 문구만 바꾸고 스타일은 건드리지 않을게요. 지금 통합 테스트를 돌립니다.',
    'Compris. Au-delà de 50 000 lignes, l’endpoint renvoie 413 avec un message. Côté front, je change seulement le message, pas le style. Je lance les tests d’intégration.',
    'Entendido. Si pasa de 50.000 filas, el endpoint devuelve 413 con un mensaje. En el front solo cambio el mensaje, no el estilo. Ahora ejecuto las pruebas de integración.',
  ],
  'Payment webhooks sometimes arrive twice and the same order gets paid twice. Make it idempotent and dedupe by event id.': [
    '支付回调偶尔会重复到，同一笔订单入账两次。加个幂等，按事件 id 去重',
    '決済の Webhook がたまに二重に届いて、同じ注文が二回入金されます。冪等にして、イベント id で重複を除いて。',
    '결제 웹훅이 가끔 두 번 와서 같은 주문이 두 번 입금됩니다. 멱등하게 만들고 이벤트 id로 중복을 걸러 줘.',
    'Les webhooks de paiement arrivent parfois en double et la même commande est payée deux fois. Rends-le idempotent, dédoublonne par id d’événement.',
    'Los webhooks de pago a veces llegan dos veces y el mismo pedido se cobra dos veces. Hazlo idempotente y descarta duplicados por id de evento.',
  ],
  'I looked at webhook.ts first: the event id is in evt.id. I plan to keep it in Redis for 7 days and answer duplicates with 200 right away.': [
    '我先看了 webhook.ts，事件 id 在 evt.id 里。打算用 Redis 记 7 天，重复的直接回 200。',
    'まず webhook.ts を見ました。イベント id は evt.id にあります。Redis に 7 日間記録して、重複はそのまま 200 を返すつもりです。',
    '먼저 webhook.ts를 봤습니다. 이벤트 id는 evt.id에 있어요. Redis에 7일 동안 기록하고, 중복이면 바로 200을 돌려줄 생각입니다.',
    'J’ai d’abord regardé webhook.ts : l’id d’événement est dans evt.id. Je prévois de le garder 7 jours dans Redis et de répondre 200 directement aux doublons.',
    'Primero miré webhook.ts: el id del evento está en evt.id. Pienso guardarlo 7 días en Redis y responder 200 directamente a los duplicados.',
  ],
  'Lazy-load the product page images below the fold.': [
    '商品详情页第一屏以外的图片改成懒加载',
    '商品ページで、最初の画面より下の画像を遅延読み込みにして。',
    '상품 페이지에서 첫 화면 아래 이미지는 지연 로딩으로 바꿔 줘.',
    'Charge en différé les images de la fiche produit sous la ligne de flottaison.',
    'Carga en diferido las imágenes de la página de producto que no se ven al principio.',
  ],
  'Done: the first 3 images load as before, the rest load 200px before they scroll into view. Lighthouse performance went from 71 to 89. 3 commits are in. Tell me whether to merge.': [
    '做完了：首屏 3 张照常加载，其余进入视口前 200px 再加载。Lighthouse 性能分从 71 到 89。已经提交 3 个提交，等你说合不合。',
    '完了しました。最初の 3 枚は今までどおり読み込み、残りは表示領域の 200px 手前で読み込みます。Lighthouse のパフォーマンスは 71 から 89 に。3 件コミット済みです。マージするか教えてください。',
    '끝났습니다. 첫 화면 3장은 그대로 불러오고, 나머지는 화면에 들어오기 200px 전에 불러옵니다. Lighthouse 성능 점수는 71에서 89로 올랐어요. 커밋 3개 해 두었습니다. 병합할지 알려 주세요.',
    'C’est fait : les 3 premières images se chargent comme avant, les autres 200 px avant d’apparaître. Performance Lighthouse : de 71 à 89. 3 commits faits. Dites-moi s’il faut fusionner.',
    'Listo: las 3 primeras imágenes cargan como antes y el resto 200 px antes de verse. El rendimiento en Lighthouse pasó de 71 a 89. Hay 3 commits. Dime si lo fusiono.',
  ],
  'git commit -m "Lazy-load product page images"': [
    'git commit -m "商品详情页图片懒加载"',
    'git commit -m "Lazy-load product page images"',
    'git commit -m "Lazy-load product page images"',
    'git commit -m "Lazy-load product page images"',
    'git commit -m "Lazy-load product page images"',
  ],
  'Add end-to-end tests for checkout, on all three browsers.': [
    '给结算页补端到端测试，三个浏览器都跑',
    '決済ページに E2E テストを追加して。3 つのブラウザ全部で。',
    '결제 페이지에 E2E 테스트를 추가해 줘. 브라우저 세 개 모두에서.',
    'Ajoute des tests de bout en bout pour le paiement, sur les trois navigateurs.',
    'Añade pruebas end-to-end del pago, en los tres navegadores.',
  ],
  'Running checkout.spec.ts on all three browsers.': [
    '开始跑 checkout.spec.ts，三个浏览器一起。',
    'checkout.spec.ts を 3 つのブラウザで同時に流し始めました。',
    'checkout.spec.ts를 브라우저 세 개에서 함께 돌리기 시작했습니다.',
    'Je lance checkout.spec.ts sur les trois navigateurs.',
    'Ejecutando checkout.spec.ts en los tres navegadores.',
  ],
  'Hook up Firebase push for both platforms, and add a switch in Settings.': [
    '接 Firebase 推送，iOS 和安卓都要，设置页加一个开关',
    'Firebase のプッシュを両方のプラットフォームでつないで、設定画面にスイッチを付けて。',
    'Firebase 푸시를 두 플랫폼 모두 연결하고, 설정 화면에 스위치를 하나 넣어 줘.',
    'Branche les notifications Firebase sur les deux plateformes et ajoute un interrupteur dans Réglages.',
    'Conecta las notificaciones de Firebase en ambas plataformas y añade un interruptor en Ajustes.',
  ],
  'Registration is wired up on both platforms, and Settings has the switch. One thing for you to decide: when to ask for push permission.': [
    'iOS 和安卓都接好了注册，设置页加了开关。还有一件事要你定：什么时候问推送权限。',
    '両方のプラットフォームで登録処理をつなぎ、設定画面にスイッチを付けました。ひとつ決めてほしいことがあります。プッシュ通知の許可をいつ聞くかです。',
    '두 플랫폼 모두 등록을 연결했고 설정 화면에 스위치를 넣었습니다. 하나 정해 주셔야 할 게 있어요. 푸시 권한을 언제 물을지요.',
    'L’inscription est branchée sur les deux plateformes et l’interrupteur est dans Réglages. Une chose à décider : quand demander l’autorisation des notifications.',
    'El registro ya funciona en ambas plataformas y Ajustes tiene el interruptor. Queda una cosa por decidir: cuándo pedir permiso de notificaciones.',
  ],
  'The order list is too slow. Work out how to index it, and show me a plan first.': [
    '订单列表太慢了，看看怎么加索引，先出方案给我看',
    '注文一覧が遅すぎます。インデックスの付け方を考えて、まず計画を見せて。',
    '주문 목록이 너무 느려. 인덱스를 어떻게 걸지 보고, 먼저 계획을 보여 줘.',
    'La liste des commandes est trop lente. Regarde comment l’indexer et montre-moi d’abord un plan.',
    'La lista de pedidos va muy lenta. Mira cómo indexarla y enséñame primero un plan.',
  ],
  'I checked the query plan: it’s a full table scan. The plan is ready for your approval.': [
    '查了执行计划，现在是全表扫描。方案写好了，等你批。',
    '実行計画を確認したところ、全件スキャンでした。計画を書いたので、承認をお願いします。',
    '실행 계획을 보니 전체 테이블 스캔입니다. 계획을 써 두었으니 승인해 주세요.',
    'J’ai vérifié le plan d’exécution : c’est un parcours complet de la table. Le plan attend votre validation.',
    'Revisé el plan de ejecución: recorre toda la tabla. El plan está listo para que lo apruebes.',
  ],
  'Nobody uses the old reports scripts anymore. Delete them and note it in the README.': [
    '旧的 reports 脚本都没人用了，删掉，README 里说明一下',
    '古い reports スクリプトはもう誰も使っていないので削除して、README に書いておいて。',
    '예전 reports 스크립트는 이제 아무도 안 써. 지우고 README에 적어 줘.',
    'Plus personne n’utilise les anciens scripts reports. Supprime-les et note-le dans le README.',
    'Ya nadie usa los scripts antiguos de reports. Bórralos y anótalo en el README.',
  ],
  'Deleted daily.js and updated the README. weekly.js is still used by cron, so I stopped to ask you.': [
    '删了 daily.js，README 改好了。weekly.js 还被 cron 引用，我先停下问你。',
    'daily.js を削除し、README を直しました。weekly.js はまだ cron から使われているので、いったん止めて確認します。',
    'daily.js를 지우고 README를 고쳤습니다. weekly.js는 아직 cron에서 쓰고 있어서 일단 멈추고 여쭤봅니다.',
    'daily.js supprimé, README mis à jour. weekly.js est encore appelé par cron, je m’arrête pour vous demander.',
    'Borré daily.js y actualicé el README. weekly.js aún lo usa cron, así que paro para preguntarte.',
  ],
  'Cart quantities don’t match between the app and the web. Sync them, with the server as the source of truth.': [
    '购物车在手机和网页上数量对不上，做个同步，以服务器为准',
    'カートの数量がアプリとウェブで合いません。サーバーを正として同期して。',
    '장바구니 수량이 앱과 웹에서 안 맞아. 서버 기준으로 동기화해 줘.',
    'Les quantités du panier ne correspondent pas entre l’app et le web. Synchronise-les, le serveur fait foi.',
    'Las cantidades del carrito no coinciden entre la app y la web. Sincronízalas tomando el servidor como referencia.',
  ],
  'Sync is done: on a conflict, the server’s quantity wins and the user gets a notice. Tests pass. Not committed yet.': [
    '同步写好了，冲突时以服务器的数量为准并提示一下。测试过了，还没提交。',
    '同期を書きました。食い違ったときはサーバーの数量を優先し、ひとこと知らせます。テストは通りましたが、まだコミットしていません。',
    '동기화를 작성했습니다. 충돌하면 서버 수량을 따르고 안내를 띄웁니다. 테스트는 통과했고 아직 커밋하지 않았어요.',
    'La synchro est faite : en cas de conflit, la quantité du serveur l’emporte et un message s’affiche. Les tests passent. Pas encore commité.',
    'La sincronización está lista: si hay conflicto, gana la cantidad del servidor y se avisa. Las pruebas pasan. Aún sin commit.',
  ],
  'Send a reminder 3 days before a coupon expires. Run it every morning at 9.': [
    '优惠券过期前 3 天发提醒，每天早上 9 点跑一次',
    'クーポンの期限 3 日前にリマインドを送って。毎朝 9 時に実行。',
    '쿠폰 만료 3일 전에 알림을 보내 줘. 매일 아침 9시에 실행.',
    'Envoie un rappel 3 jours avant l’expiration d’un coupon. Tous les matins à 9 h.',
    'Envía un aviso 3 días antes de que caduque un cupón. Cada mañana a las 9.',
  ],
  'Turn this week’s three design reviews into one page, grouped by screen.': [
    '把这周三次设计评审的记录整理成一页，按页面分',
    '今週 3 回のデザインレビューのメモを、画面ごとに 1 ページにまとめて。',
    '이번 주 디자인 리뷰 세 번의 기록을 화면별로 한 페이지에 정리해 줘.',
    'Rassemble les trois revues de design de la semaine sur une page, classées par écran.',
    'Junta las tres revisiones de diseño de esta semana en una página, por pantalla.',
  ],
  'Done, in reviews/2026-11-week1.md: three sections (home, product, checkout), each with decisions and open questions.': [
    '整理好了，放在 reviews/2026-11-week1.md，按首页、商品页、结算页分了三节，每节列了结论和待定。',
    'まとめました。reviews/2026-11-week1.md に、トップ・商品・決済の 3 節に分けて、それぞれ結論と保留を書いています。',
    '정리했습니다. reviews/2026-11-week1.md에 홈, 상품, 결제 세 절로 나누고 절마다 결론과 미정 사항을 적었습니다.',
    'C’est fait, dans reviews/2026-11-week1.md : trois sections (accueil, produit, paiement), chacune avec décisions et points ouverts.',
    'Listo, en reviews/2026-11-week1.md: tres secciones (portada, producto, pago), cada una con decisiones y temas pendientes.',
  ],
  'All 12 integration tests pass. Exporting 50,000 rows takes 1.8 s, with a 140 MB memory peak. Want me to commit?': [
    '集成测试 12 个都过了。导出 5 万行用时 1.8 秒，内存峰值 140MB。接下来要我提交吗？',
    '結合テスト 12 件すべて通りました。5 万行のエクスポートは 1.8 秒、メモリのピークは 140MB です。コミットしますか？',
    '통합 테스트 12개 모두 통과했습니다. 5만 행 내보내기에 1.8초, 메모리 최대 140MB입니다. 커밋할까요?',
    'Les 12 tests d’intégration passent. L’export de 50 000 lignes prend 1,8 s, pic mémoire 140 Mo. Je commite ?',
    'Pasan las 12 pruebas de integración. Exportar 50.000 filas tarda 1,8 s, con un pico de 140 MB. ¿Hago commit?',
  ],

  // ---------- Today ----------
  'Merge image lazy-loading into main': ['把图片懒加载合进 main', '画像の遅延読み込みを main にマージ', '이미지 지연 로딩을 main에 병합', 'Fusionner le chargement différé dans main', 'Fusionar la carga diferida en main'],
  '3 commits passed tests and build, and Lighthouse went from 71 to 89. Leaving it longer risks conflicts with the checkout changes.': [
    '3 个提交已经过了测试和构建，Lighthouse 从 71 到 89。再放着容易和结算页的改动冲突。',
    '3 件のコミットはテストとビルドを通過し、Lighthouse は 71 から 89 に。このまま置くと決済ページの変更とぶつかりやすくなります。',
    '커밋 3개가 테스트와 빌드를 통과했고 Lighthouse는 71에서 89로 올랐습니다. 더 두면 결제 페이지 변경과 충돌하기 쉬워요.',
    '3 commits ont passé tests et build, Lighthouse de 71 à 89. Attendre plus risque des conflits avec les changements du paiement.',
    '3 commits pasaron pruebas y build, y Lighthouse subió de 71 a 89. Si se deja más, puede chocar con los cambios del pago.',
  ],
  'Branch lazy-images has 3 commits, committed 38 minutes ago': [
    '分支 lazy-images 有 3 个提交，38 分钟前提交',
    'ブランチ lazy-images に 38 分前のコミットが 3 件',
    'lazy-images 브랜치에 38분 전 커밋 3개',
    'La branche lazy-images a 3 commits, d’il y a 38 minutes',
    'La rama lazy-images tiene 3 commits de hace 38 minutos',
  ],
  'pnpm test gallery and pnpm build both passed': [
    'pnpm test gallery 和 pnpm build 都过了',
    'pnpm test gallery と pnpm build はどちらも通過',
    'pnpm test gallery와 pnpm build 모두 통과',
    'pnpm test gallery et pnpm build passent',
    'pnpm test gallery y pnpm build pasaron',
  ],
  'Merges locally only, no release': ['只在本机合并，不发版', 'ローカルでマージするだけで、リリースはしない', '로컬에서 병합만 하고 릴리스는 안 함', 'Fusion en local seulement, pas de mise en ligne', 'Solo fusiona en local, sin publicar'],
  'Release shop-web with the homepage redesign and copy': [
    '发一版 shop-web，带上首页改版和文案',
    'トップのリニューアルと文言を含めて shop-web をリリース',
    '홈페이지 개편과 문구를 담아 shop-web 릴리스',
    'Publier shop-web avec la refonte et les textes de l’accueil',
    'Publicar shop-web con el rediseño y los textos de la portada',
  ],
  'The redesign went into main yesterday and the copy today. Production is still on v2.7.1 from 3 days ago.': [
    '首页改版昨天合进 main，文案今天合进去，线上还是 3 天前的 v2.7.1。',
    'リニューアルは昨日、文言は今日 main にマージ済み。本番はまだ 3 日前の v2.7.1 です。',
    '개편은 어제, 문구는 오늘 main에 병합됐습니다. 운영은 아직 3일 전 v2.7.1입니다.',
    'La refonte est dans main depuis hier, les textes depuis aujourd’hui. La production est encore en v2.7.1, d’il y a 3 jours.',
    'El rediseño entró en main ayer y los textos hoy. Producción sigue en la v2.7.1 de hace 3 días.',
  ],
  'main is 2 changes ahead of production': ['main 比线上多 2 件事', 'main は本番より 2 件先行', 'main이 운영보다 2건 앞서 있음', 'main a 2 changements d’avance sur la production', 'main lleva 2 cambios más que producción'],
  'On Tuesday you said “ship it once the redesign is in”': [
    '你周二说过「改版合进去就发」',
    '火曜に「リニューアルが入ったら出す」と言っていました',
    '화요일에 「개편이 들어가면 릴리스」라고 하셨어요',
    'Mardi, vous avez dit « on publie dès que la refonte est dedans »',
    'El martes dijiste «publicamos en cuanto entre el rediseño»',
  ],
  'See why the checkout tests are stuck': ['看一下结算页测试为什么卡住', '決済ページのテストが止まっている理由を見る', '결제 테스트가 왜 멈췄는지 보기', 'Voir pourquoi les tests du paiement bloquent', 'Ver por qué se atascan las pruebas del pago'],
  'Playwright has printed nothing for 47 minutes. It may be stuck on Safari.': [
    'Playwright 已经 47 分钟没有输出，可能卡在 Safari。',
    'Playwright が 47 分間何も出力していません。Safari で止まっているかもしれません。',
    'Playwright가 47분째 출력이 없습니다. Safari에서 멈췄을 수 있어요.',
    'Playwright n’a rien affiché depuis 47 minutes. Il bloque peut-être sur Safari.',
    'Playwright lleva 47 minutos sin mostrar nada. Puede estar atascado en Safari.',
  ],
  'The last command was pnpm playwright test checkout.spec.ts': [
    '最后一条命令是 pnpm playwright test checkout.spec.ts',
    '最後のコマンドは pnpm playwright test checkout.spec.ts',
    '마지막 명령은 pnpm playwright test checkout.spec.ts',
    'La dernière commande était pnpm playwright test checkout.spec.ts',
    'El último comando fue pnpm playwright test checkout.spec.ts',
  ],
  'Possibly stuck on a Safari sign-in prompt': [
    '可能卡在 Safari 的登录弹窗',
    'Safari のログインダイアログで止まっている可能性',
    'Safari 로그인 팝업에서 멈췄을 가능성',
    'Peut-être bloqué sur une fenêtre de connexion Safari',
    'Quizá atascado en un aviso de inicio de sesión de Safari',
  ],
  'Commit the cart sync': ['把购物车同步提交了', 'カート同期をコミットする', '장바구니 동기화 커밋하기', 'Commiter la synchro du panier', 'Hacer commit de la sincronización del carrito'],
  '4 files changed and tests pass, but the window closed 5 hours ago and nothing is committed.': [
    '改了 4 个文件、测试都过了，但窗口已经关了 5 小时，改动还没提交。',
    '4 ファイルを変更しテストも通過しましたが、ウィンドウは 5 時間前に閉じられ、変更はまだコミットされていません。',
    '파일 4개를 바꾸고 테스트도 통과했지만, 창이 5시간 전에 닫혔고 변경은 아직 커밋되지 않았습니다.',
    '4 fichiers modifiés et les tests passent, mais la fenêtre est fermée depuis 5 heures et rien n’est commité.',
    '4 archivos cambiados y las pruebas pasan, pero la ventana se cerró hace 5 horas y no hay commit.',
  ],
  'cart-sync has 4 uncommitted files': ['cart-sync 有 4 个文件没提交', 'cart-sync に未コミットのファイルが 4 つ', 'cart-sync에 커밋 안 된 파일 4개', 'cart-sync a 4 fichiers non commités', 'cart-sync tiene 4 archivos sin commit'],
  'Renew the certificate for the api domain': ['续一下 api 域名的证书', 'api ドメインの証明書を更新', 'api 도메인 인증서 갱신', 'Renouveler le certificat du domaine api', 'Renovar el certificado del dominio api'],
  'The certificate expires on November 19, in 12 days.': [
    '证书 11 月 19 日到期，还有 12 天。',
    '証明書は 11 月 19 日に期限切れ。あと 12 日です。',
    '인증서가 11월 19일에 만료됩니다. 12일 남았어요.',
    'Le certificat expire le 19 novembre, dans 12 jours.',
    'El certificado caduca el 19 de noviembre, en 12 días.',
  ],
  'infra’s cert-check says it expires in 12 days': [
    'infra 的 cert-check 输出写着 12 天后到期',
    'infra の cert-check の出力に「12 日後に期限切れ」',
    'infra의 cert-check 출력에 12일 후 만료',
    'Le cert-check d’infra indique une expiration dans 12 jours',
    'El cert-check de infra dice que caduca en 12 días',
  ],
  'Needs you to sign in to the cloud console': ['要你登录云服务商的控制台', 'クラウドのコンソールへのログインが必要', '클라우드 콘솔에 로그인해야 함', 'Il faut vous connecter à la console cloud', 'Tienes que entrar en la consola de la nube'],
  'Send the 4 open design questions to the designer': ['把设计评审的 4 个待定发给设计师', 'デザインレビューの保留 4 件をデザイナーに送る', '디자인 리뷰 미정 사항 4개를 디자이너에게 보내기', 'Envoyer les 4 points ouverts au designer', 'Enviar al diseñador los 4 temas pendientes'],
  'The review notes have 4 open items': ['评审记录里有 4 条「待定」', 'レビューのメモに「保留」が 4 件', '리뷰 기록에 「미정」이 4개', 'Les notes de revue contiennent 4 points ouverts', 'Las notas de revisión tienen 4 temas pendientes'],
  'Go over the push copy with the PM in person': ['和产品当面过一遍推送文案', 'プッシュ通知の文言を PM と対面で確認', 'PM과 푸시 문구를 직접 같이 보기', 'Relire les textes des notifications avec le PM', 'Repasar los textos de las notificaciones con producto'],
  'You said the push copy should be decided in person': ['你说过推送文案要当面定', 'プッシュの文言は対面で決めると言っていました', '푸시 문구는 직접 만나서 정하자고 하셨어요', 'Vous avez dit que les textes se décident en personne', 'Dijiste que los textos se deciden en persona'],
  'Check whether payment webhooks still double-charge': [
    '看支付回调还有没有重复入账',
    '決済 Webhook の二重入金がまだあるか確認',
    '결제 웹훅 중복 입금이 남았는지 확인',
    'Vérifier si les webhooks de paiement doublent encore',
    'Comprobar si los webhooks de pago siguen duplicando',
  ],
  'You said to check the logs three days after release': [
    '你说过上线三天后看一眼日志',
    'リリース 3 日後にログを見ると言っていました',
    '릴리스 3일 뒤에 로그를 보자고 하셨어요',
    'Vous avez dit de regarder les logs trois jours après la mise en ligne',
    'Dijiste que mirarías los logs tres días después de publicar',
  ],
  'Ship it, then in three days check the logs for duplicate evt.id': [
    '先上线，三天后看看日志里还有没有重复的 evt.id',
    'まずリリースして、3 日後にログに重複した evt.id がないか見よう',
    '일단 릴리스하고, 3일 뒤에 로그에 중복 evt.id가 있는지 보자',
    'On publie, et dans trois jours on cherche des evt.id en double dans les logs',
    'Publicamos y en tres días buscamos evt.id duplicados en los logs',
  ],
  'infra’s Terraform upgrade: waits for next week’s maintenance window, too early to raise now': [
    'infra 的 Terraform 升级：要等下周维护窗口，现在提太早',
    'infra の Terraform 更新：来週のメンテナンス枠待ちで、今出すには早い',
    'infra Terraform 업그레이드: 다음 주 점검 시간까지 기다려야 해서 지금은 이릅니다',
    'Mise à jour Terraform d’infra : attend la maintenance de la semaine prochaine, trop tôt pour en parler',
    'Actualización de Terraform en infra: espera a la ventana de mantenimiento de la semana que viene, aún es pronto',
  ],
  'Homepage redesign merged into main': ['首页改版合进 main', 'トップのリニューアルを main にマージ', '홈페이지 개편 main에 병합', 'Refonte de l’accueil fusionnée dans main', 'Rediseño de la portada fusionado en main'],
  'React Native 0.82 upgrade released': ['升级 React Native 0.82 发版上线', 'React Native 0.82 への更新をリリース', 'React Native 0.82 업그레이드 릴리스', 'Passage à React Native 0.82 mis en ligne', 'Actualización a React Native 0.82 publicada'],
  'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.': [
    '电脑上的 Claude Code 登录过期了。请在电脑上运行一次 claude，重新登录后再发。',
    'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.',
    'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.',
    'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.',
    'Claude Code on the computer has signed out. Run claude once on the computer, sign in again, then send again.',
  ],

  // ---------- Strings that had no translation before (they stayed Chinese in every language): the other languages use the English text ----------
  'Pull the latest main from the server and merge it into this branch': [
    '拉服务器最新 main 并合入本分支',
    'Pull the latest main from the server and merge it into this branch',
    'Pull the latest main from the server and merge it into this branch',
    'Pull the latest main from the server and merge it into this branch',
    'Pull the latest main from the server and merge it into this branch',
  ],
  '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}': [
    '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"商品详情页图片懒加载"}',
    '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}',
    '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}',
    '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}',
    '{"repo":"acme/shop-web","base":"main","head":"lazy-images","title":"Lazy-load product page images"}',
  ],
  'Which format should amounts use in the exported CSV?': [
    '导出的 CSV 里金额用什么格式？',
    'Which format should amounts use in the exported CSV?',
    'Which format should amounts use in the exported CSV?',
    'Which format should amounts use in the exported CSV?',
    'Which format should amounts use in the exported CSV?',
  ],
  'Two decimals': ['两位小数', 'Two decimals', 'Two decimals', 'Two decimals', 'Two decimals'],
  '12.50, ready to use in finance spreadsheets': [
    '12.50，财务表格直接能用',
    '12.50, ready to use in finance spreadsheets',
    '12.50, ready to use in finance spreadsheets',
    '12.50, ready to use in finance spreadsheets',
    '12.50, ready to use in finance spreadsheets',
  ],
  'Integer in cents': ['按分存整数', 'Integer in cents', 'Integer in cents', 'Integer in cents', 'Integer in cents'],
  '1250, same as in the database, no precision issues': [
    '1250，和数据库里一样，不会有精度问题',
    '1250, same as in the database, no precision issues',
    '1250, same as in the database, no precision issues',
    '1250, same as in the database, no precision issues',
    '1250, same as in the database, no precision issues',
  ],
  'With currency symbol': ['带币种符号', 'With currency symbol', 'With currency symbol', 'With currency symbol', 'With currency symbol'],
  '$12.50, easy for people to read, but Excel does not treat it as a number': [
    '¥12.50，给人看方便，但 Excel 不当数字',
    '$12.50, easy for people to read, but Excel does not treat it as a number',
    '$12.50, easy for people to read, but Excel does not treat it as a number',
    '$12.50, easy for people to read, but Excel does not treat it as a number',
    '$12.50, easy for people to read, but Excel does not treat it as a number',
  ],
  'Which kinds of push notifications should v1 support?': [
    '第一版要支持哪几种推送？',
    'Which kinds of push notifications should v1 support?',
    'Which kinds of push notifications should v1 support?',
    'Which kinds of push notifications should v1 support?',
    'Which kinds of push notifications should v1 support?',
  ],
  'Shipping updates': ['发货通知', 'Shipping updates', 'Shipping updates', 'Shipping updates', 'Shipping updates'],
  'Price drops': ['降价提醒', 'Price drops', 'Price drops', 'Price drops', 'Price drops'],
  'Coupons about to expire': ['优惠券快过期', 'Coupons about to expire', 'Coupons about to expire', 'Coupons about to expire', 'Coupons about to expire'],
  'Marketing campaigns': ['营销活动', 'Marketing campaigns', 'Marketing campaigns', 'Marketing campaigns', 'Marketing campaigns'],
  'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.': [
    '评审记录里的「待定」要不要单独整理成一页？要的话写一下标题。',
    'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.',
    'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.',
    'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.',
    'Should the “TBD” items in the review notes be collected into a separate page? If so, write a title.',
  ],
  '    header: true, columns: [\'Order no.\', \'Ordered at\', \'Amount\', \'Status\'], bom: true,': [
    '    header: true, columns: [\'订单号\', \'下单时间\', \'金额\', \'状态\'], bom: true,',
    '    header: true, columns: [\'Order no.\', \'Ordered at\', \'Amount\', \'Status\'], bom: true,',
    '    header: true, columns: [\'Order no.\', \'Ordered at\', \'Amount\', \'Status\'], bom: true,',
    '    header: true, columns: [\'Order no.\', \'Ordered at\', \'Amount\', \'Status\'], bom: true,',
    '    header: true, columns: [\'Order no.\', \'Ordered at\', \'Amount\', \'Status\'], bom: true,',
  ],
  'Push the finished branch to the server so a teammate can review it': [
    '把改好的分支推到服务器，让同事审',
    'Push the finished branch to the server so a teammate can review it',
    'Push the finished branch to the server so a teammate can review it',
    'Push the finished branch to the server so a teammate can review it',
    'Push the finished branch to the server so a teammate can review it',
  ],
  '  it(\'exports CSV by the current filter\', async () => {': [
    '  it(\'按筛选条件导出 CSV\', async () => {',
    '  it(\'exports CSV by the current filter\', async () => {',
    '  it(\'exports CSV by the current filter\', async () => {',
    '  it(\'exports CSV by the current filter\', async () => {',
    '  it(\'exports CSV by the current filter\', async () => {',
  ],
  'Run the tests the project declares': ['跑项目已声明的测试', 'Run the tests the project declares', 'Run the tests the project declares', 'Run the tests the project declares', 'Run the tests the project declares'],
  'Local build': ['本地构建', 'Local build', 'Local build', 'Local build', 'Local build'],
  'Check git status and diff': ['看 git 状态和差异', 'Check git status and diff', 'Check git status and diff', 'Check git status and diff', 'Check git status and diff'],
  'Lint and format': ['代码检查和格式化', 'Lint and format', 'Lint and format', 'Lint and format', 'Lint and format'],
  'Run pnpm test': ['运行 pnpm test', 'Run pnpm test', 'Run pnpm test', 'Run pnpm test', 'Run pnpm test'],
  'Order no.': ['订单号', 'Order no.', 'Order no.', 'Order no.', 'Order no.'],
  'Paid': ['已支付', 'Paid', 'Paid', 'Paid', 'Paid'],
};

// Column of each language in a table row ('en' has none: it is the key itself).
const IDX: Record<string, number> = { zh: 0, 'zh-CN': 0, ja: 1, ko: 2, fr: 3, es: 4 };

/** Swap every string in the object that matches a table key exactly for the lang version (deep copy, the original is untouched). 'en' (the source text) returns the value as is. */
export function translateDemo<V>(value: V, lang: string): V {
  if (!(lang in IDX)) return value;
  const i = IDX[lang];
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return T[v]?.[i] ?? v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as V;
}

/** The plan text is one multi-line block; the table holds it line by line, so translate it line by line. */
export function translateLines(text: string, lang: string): string {
  return text
    .split('\n')
    .map((l) => translateDemo(l, lang))
    .join('\n');
}
