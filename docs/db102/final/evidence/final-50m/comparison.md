# Before and after: generated tables

## T02, current code

| Statement | 1 client before: median / p95 ms (n) | 1 client after | Ratio | 8 clients before | 8 clients after | Rows read before | Rows read after | Plan before | Plan after | Target |
|---|--:|--:|--:|--:|--:|--:|--:|---|---|---|
| Marketplace newest products: page | 20.4 / 31.3 (30) | 97 / 334 (30) | 0.21× | 66.4 / 308 (479) | 50.5 / 180 (694) | 12,074 | 12,074 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Marketplace newest products: total | 11.5 / 33.8 (30) | 34.2 / 295 (30) | 0.34× | 21.8 / 207 (1212) | 15.7 / 30.4 (2506) | 2,030 | 2,030 | <derived2>:FULL SCAN, t:FULL SCAN, p:ix_products_store_active, s:PRIMARY | <derived2>:FULL SCAN, t:FULL SCAN, p:ix_products_store_active, s:PRIMARY | met |
| Search, common word: page | 24 / 66.9 (30) | 49.8 / 383 (30) | 0.48× | 51.7 / 120 (812) | 70.9 / 299 (385) | 12,075 | 12,075 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, common word: total | 18.7 / 35.5 (30) | 40.1 / 115 (30) | 0.47× | 36.6 / 82.5 (1134) | 58.2 / 113 (722) | 12,770 | 12,770 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Search, two words: page | 22.9 / 32.6 (30) | 70.5 / 186 (30) | 0.32× | 49.5 / 91.1 (883) | 70 / 169 (531) | 12,075 | 12,075 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, two words: total | 21.9 / 35.8 (30) | 44.7 / 121 (30) | 0.49× | 43.3 / 104 (947) | 60.8 / 171 (629) | 12,397 | 12,397 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Search, few matches: page | 22.5 / 41.2 (30) | 34.7 / 143 (30) | 0.65× | 48.8 / 103 (867) | 70.2 / 179 (594) | 12,132 | 12,132 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, few matches: total | 30.4 / 272 (30) | 29.7 / 41 (30) | 1.02× | 47.1 / 118 (854) | 62 / 188 (598) | 12,075 | 12,075 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Search, no match: page | 21.8 / 74.7 (30) | 55.6 / 991 (30) | 0.39× | 48.1 / 80.3 (932) | 61.8 / 118 (694) | 12,006 | 12,006 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Price filter: page | 19.6 / 52.5 (30) | 22.1 / 52 (30) | 0.89× | 34.8 / 122 (1067) | 38.2 / 110 (1072) | 12,131 | 12,131 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Price filter: total | 15.7 / 34.1 (30) | 21.4 / 39.5 (30) | 0.73× | 21 / 52.9 (1888) | 28.5 / 58.4 (1268) | 12,711 | 12,711 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Merchant sales, largest store, 90 days: totals | 249 / 406 (30) | 205 / 640 (29) | 1.22× | 720 / 1,742 (56) | 518 / 608 (96) | 349,363 | 174,683 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, largest store, 90 days: by status | 249 / 342 (30) | 182 / 407 (30) | 1.37× | 617 / 830 (80) | 316 / 427 (151) | 174,688 | 174,688 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, largest store, 90 days: daily | 283 / 380 (28) | 228 / 366 (30) | 1.24× | 834 / 908 (64) | 599 / 832 (80) | 174,772 | 174,772 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, largest store, 90 days: top products | 1,267 / max 1,694 (8) | 1,725 / max 2,261 (6) | 0.73× | 3,585 / max 3,736 (16) | 3,532 / max 3,740 (16) | 406,030 | 406,030 | <derived2>:FULL SCAN, p:PRIMARY, o:ix_orders_store_time, i:ix_order_items_order | <derived2>:FULL SCAN, p:PRIMARY, o:ix_orders_store_report, i:ix_order_items_order | miss |
| Merchant sales, smallest store, 90 days: totals | 19 / 37.2 (30) | 17.2 / 179 (30) | 1.1× | 26.2 / 61.5 (1473) | 21.8 / 35.6 (2012) | 3,455 | 3,455 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: by status | 17.4 / 36.3 (30) | 14.6 / 24.3 (30) | 1.19× | 24.8 / 47.1 (1665) | 20 / 200 (1225) | 3,460 | 3,460 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: daily | 22.1 / 160 (30) | 19.7 / 33.7 (30) | 1.12× | 35.5 / 94.9 (1135) | 29.3 / 70.7 (1334) | 3,544 | 3,544 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: top products | 29.6 / 125 (30) | 34.1 / 57.3 (30) | 0.87× | 49.9 / 93.6 (869) | 59.7 / 94.2 (737) | 8,016 | 8,016 | <derived2>:FULL SCAN, p:PRIMARY, o:ix_orders_store_time, i:ix_order_items_order | <derived2>:FULL SCAN, p:PRIMARY, o:ix_orders_store_report, i:ix_order_items_order | met |
| Merchant orders, confirmed, largest store: orders | 16.7 / 40.9 (30) | 16.7 / 34.5 (30) | 1× | 33.3 / 62 (1352) | 25.8 / 41.6 (1632) | 388 | 388 | s:PRIMARY, o:uq_orders_scope_id | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, confirmed, smallest store: orders | 34.7 / 86.2 (30) | 16.6 / 25.2 (30) | 2.09× | 74.4 / 189 (546) | 28 / 45.8 (1563) | 6,943 | 442 | s:PRIMARY, o:ix_orders_store_time | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, cancelled, largest store: orders | 17.3 / 44.5 (30) | 24.1 / 79.9 (30) | 0.72× | 32.8 / 91.5 (1118) | 28.3 / 45.2 (1515) | 487 | 487 | s:PRIMARY, o:uq_orders_scope_id | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, cancelled, smallest store: orders | 35 / 64.2 (30) | 24.9 / 238 (30) | 1.41× | 68 / 136 (624) | 28.6 / 41.4 (1506) | 6,943 | 496 | s:PRIMARY, o:ix_orders_store_time | s:PRIMARY, o:uq_orders_scope_id | met |
| Admin overview, 90 days: customers | 29.4 / 138 (30) | 21.9 / 41.5 (30) | 1.34× | 23.6 / 56.5 (1574) | 36.6 / 51.7 (1266) | 50,004 | 50,004 | customers:FULL SCAN | customers:FULL SCAN | met |
| Admin overview, 90 days: orders by status | 3,656 / max 4,044 (5) | 2,466 / max 2,579 (5) | 1.48× | 7,799 / max 7,843 (8) | 7,254 / max 7,337 (8) | 12,493,087 | 4,986,160 | orders:FULL SCAN | orders:ix_orders_placed_report | miss |
| Admin overview, 90 days: sales by currency | 4,069 / max 4,435 (5) | 2,257 / max 2,393 (5) | 1.8× | 11,120 / max 11,144 (8) | 6,191 / max 6,191 (8) | 12,393,193 | 4,886,266 | orders:FULL SCAN | orders:ix_orders_placed_report | miss |
| Admin events by day, 90 days: events | 3,175 / max 3,282 (5) | 17.8 / 38.6 (30) | 178× | 7,560 / max 7,624 (8) | 19.7 / 38.6 (2008) | 19,944,783 | 631 | <derived2>:FULL SCAN, events:ix_events_time | event_daily_counts:PRIMARY | met |
| Admin events by type, 90 days: events | 17,175 / max 18,895 (5) | 13.6 / 33.3 (30) | 1,263× | skipped | 16 / 26.9 (2546) | 49,972,316 | 1,269 | events:FULL SCAN | event_daily_counts:PRIMARY | met |
| Admin events by day, 30 days: events | 1,055 / max 1,237 (9) | 17.8 / 179 (30) | 59.29× | 2,548 / 2,793 (24) | 15.6 / 29.9 (2471) | 6,648,263 | 211 | <derived2>:FULL SCAN, events:ix_events_time | event_daily_counts:PRIMARY | met |

## T02, original code

| Statement | 1 client before: median / p95 ms (n) | 1 client after | Ratio | 8 clients before | 8 clients after | Rows read before | Rows read after | Plan before | Plan after | Target |
|---|--:|--:|--:|--:|--:|--:|--:|---|---|---|
| Marketplace newest products: total | 11.5 / 33.8 (30) | 34.2 / 295 (30) | 0.34× |  |  | 2,030 | 2,030 | <derived2>:FULL SCAN, t:FULL SCAN, p:ix_products_store_active, s:PRIMARY | <derived2>:FULL SCAN, t:FULL SCAN, p:ix_products_store_active, s:PRIMARY | met |
| Search, common word: total | 18.7 / 35.5 (30) | 40.1 / 115 (30) | 0.47× |  |  | 12,770 | 12,770 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Search, two words: total | 21.9 / 35.8 (30) | 44.7 / 121 (30) | 0.49× |  |  | 12,397 | 12,397 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Search, few matches: total | 30.4 / 272 (30) | 29.7 / 41 (30) | 1.02× |  |  | 12,075 | 12,075 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Price filter: total | 15.7 / 34.1 (30) | 21.4 / 39.5 (30) | 0.73× |  |  | 12,711 | 12,711 | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | <derived2>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY | met |
| Marketplace newest products: page | 29.4 / 66.5 (30) | 29 / 122 (30) | 1.01× |  |  | 12,074 | 12,074 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, common word: page | 32.3 / 267 (30) | 31.7 / 50.6 (30) | 1.02× |  |  | 12,075 | 12,075 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, two words: page | 40.5 / 140 (30) | 33.9 / 210 (30) | 1.19× |  |  | 12,075 | 12,075 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, few matches: page | 27.9 / 70.4 (30) | 31.8 / 47.2 (30) | 0.88× |  |  | 12,132 | 12,132 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Search, no match: page | 21.6 / 59.1 (30) | 32.6 / 45.7 (30) | 0.66× |  |  | 12,006 | 12,006 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Price filter: page | 23.8 / 86.7 (30) | 21.3 / 27.5 (30) | 1.12× |  |  | 12,131 | 12,131 | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | <derived3>:FULL SCAN, p:FULL SCAN, t:PRIMARY, s:PRIMARY, c:PRIMARY, i:PRIMARY, m:uq_product_media_scope_position | met |
| Merchant sales, largest store, 90 days: totals | 249 / 406 (30) | 205 / 640 (29) | 1.22× |  |  | 349,363 | 174,683 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, largest store, 90 days: by status | 249 / 342 (30) | 182 / 407 (30) | 1.37× |  |  | 174,688 | 174,688 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, largest store, 90 days: daily | 283 / 380 (28) | 228 / 366 (30) | 1.24× |  |  | 174,772 | 174,772 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: totals | 19 / 37.2 (30) | 17.2 / 179 (30) | 1.1× |  |  | 3,455 | 3,455 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: by status | 17.4 / 36.3 (30) | 14.6 / 24.3 (30) | 1.19× |  |  | 3,460 | 3,460 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant sales, smallest store, 90 days: daily | 22.1 / 160 (30) | 19.7 / 33.7 (30) | 1.12× |  |  | 3,544 | 3,544 | o:ix_orders_store_time | o:ix_orders_store_report | met |
| Merchant orders, confirmed, largest store: orders | 16.7 / 40.9 (30) | 16.7 / 34.5 (30) | 1× |  |  | 388 | 388 | s:PRIMARY, o:uq_orders_scope_id | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, confirmed, smallest store: orders | 34.7 / 86.2 (30) | 16.6 / 25.2 (30) | 2.09× |  |  | 6,943 | 442 | s:PRIMARY, o:ix_orders_store_time | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, cancelled, largest store: orders | 17.3 / 44.5 (30) | 24.1 / 79.9 (30) | 0.72× |  |  | 487 | 487 | s:PRIMARY, o:uq_orders_scope_id | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant orders, cancelled, smallest store: orders | 35 / 64.2 (30) | 24.9 / 238 (30) | 1.41× |  |  | 6,943 | 496 | s:PRIMARY, o:ix_orders_store_time | s:PRIMARY, o:uq_orders_scope_id | met |
| Merchant sales, largest store, 90 days: top products | 7,016 / max 7,816 (5) | 15,784 / max 18,517 (5) | 0.44× |  |  | 1,100,087 | 1,100,087 | p:uq_products_scope_id, i:ix_order_items_product, o:PRIMARY | p:uq_products_scope_id, i:ix_order_items_product, o:PRIMARY | miss |
| Merchant sales, smallest store, 90 days: top products | 34.8 / 94.6 (30) | 39.1 / 231 (30) | 0.89× |  |  | 10,251 | 10,251 | o:ix_orders_store_time, i:ix_order_items_order, p:PRIMARY | o:ix_orders_store_report, i:ix_order_items_order, p:PRIMARY | met |
| Admin overview, 90 days: customers | 29.4 / 138 (30) | 21.9 / 41.5 (30) | 1.34× |  |  | 50,004 | 50,004 | customers:FULL SCAN | customers:FULL SCAN | met |
| Admin overview, 90 days: orders by status | 3,656 / max 4,044 (5) | 2,466 / max 2,579 (5) | 1.48× |  |  | 12,493,087 | 4,986,160 | orders:FULL SCAN | orders:ix_orders_placed_report | miss |
| Admin overview, 90 days: sales by currency | 4,069 / max 4,435 (5) | 2,257 / max 2,393 (5) | 1.8× |  |  | 12,393,193 | 4,886,266 | orders:FULL SCAN | orders:ix_orders_placed_report | miss |
| Admin events by type, 90 days: events | 17,175 / max 18,895 (5) | 41,104 / max 42,881 (3) | 0.42× |  |  | 49,972,316 | 49,972,316 | events:FULL SCAN | events:FULL SCAN | miss |
| Admin events by day, 90 days: events | 4,767 / max 4,926 (5) | 8,694 / max 8,915 (5) | 0.55× |  |  | 19,944,692 | 19,944,692 | events:ix_events_time | events:ix_events_time | miss |
| Admin events by day, 30 days: events | 1,719 / max 1,731 (6) | 2,947 / max 3,129 (5) | 0.58× |  |  | 6,648,232 | 6,648,232 | events:ix_events_time | events:ix_events_time | miss |

## Whole reports, current code: sum of the statement medians, ms

| Report | 1 client before | after | 8 clients before | after | Target |
|---|--:|--:|--:|--:|--:|
| Marketplace newest products | 31.9 | 131 | 88.2 | 66.2 | 1,000 |
| Search, common word | 42.7 | 89.9 | 88.3 | 129 | 2,000 |
| Search, two words | 44.8 | 115 | 92.8 | 131 | 2,000 |
| Search, few matches | 52.9 | 64.4 | 95.9 | 132 | 2,000 |
| Search, no match | 21.8 | 55.6 | 48.1 | 61.8 | 2,000 |
| Price filter | 35.3 | 43.5 | 55.8 | 66.7 | 2,000 |
| Merchant sales, largest store, 90 days | 2,049 | 2,340 | 5,756 | 4,965 | 2,000 |
| Merchant sales, smallest store, 90 days | 88.1 | 85.6 | 136 | 131 | 2,000 |
| Merchant orders, confirmed, largest store | 16.7 | 16.7 | 33.3 | 25.8 | 2,000 |
| Merchant orders, confirmed, smallest store | 34.7 | 16.6 | 74.4 | 28 | 2,000 |
| Merchant orders, cancelled, largest store | 17.3 | 24.1 | 32.8 | 28.3 | 2,000 |
| Merchant orders, cancelled, smallest store | 35 | 24.9 | 68 | 28.6 | 2,000 |
| Admin overview, 90 days | 7,754 | 4,745 | 18,943 | 13,481 | 2,000 |
| Admin events by day, 90 days | 3,175 | 17.8 | 7,560 | 19.7 | 2,000 |
| Admin events by type, 90 days | 17,175 | 13.6 | – | 16 | 2,000 |
| Admin events by day, 30 days | 1,055 | 17.8 | 2,548 | 15.6 | 2,000 |

## Answers

48 of 48 page answers have the same SHA-256 as before.

## T01, 1-client

Statement time 368,644 → 39,638 ms; run 444 → 76.4 s; calls 1607 → 1659; analytics page median 28,667 → 1,986 ms, max 35,633 → 5,205 ms.

| Query | Rank | Share % | Calls | Total ms | Average ms | Max ms |
|---|--:|--:|--:|--:|--:|--:|
| Admin: events by type | 1 → 39 | 58.2 → 0 | 13 → 13 | 214,724 → 11.3 | 16,517 → 0.9 | 21,236 → 1.4 |
| Admin: sales by currency | 2 → 2 | 15.9 → 27 | 13 → 13 | 58,733 → 10,722 | 4,518 → 825 | 6,738 → 2,102 |
| Admin: orders by status | 3 → 1 | 14.8 → 37.1 | 13 → 13 | 54,528 → 14,718 | 4,194 → 1,132 | 4,907 → 4,921 |
| Admin: events by day | 4 → 43 | 5.4 → 0 | 13 → 13 | 19,981 → 8 | 1,537 → 0.6 | 3,936 → 1.1 |
| Merchant sales: top products | 5 → 3 | 2 → 14.7 | 26 → 26 | 7,351 → 5,822 | 283 → 224 | 2,096 → 1,366 |
| Merchant sales: daily | 6 → 9 | 0.7 → 1.8 | 26 → 26 | 2,514 → 704 | 96.7 → 27.1 | 795 → 157 |
| Merchant sales: totals | 7 → 7 | 0.7 → 2 | 26 → 26 | 2,497 → 774 | 96.1 → 29.8 | 672 → 153 |
| Merchant sales: by status | 8 → 12 | 0.6 → 1.2 | 26 → 26 | 2,318 → 456 | 89.2 → 17.6 | 616 → 96.7 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 9 → 5 | 0.2 → 2.2 | 52 → 52 | 821 → 864 | 15.8 → 16.6 | 21.7 → 23.3 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 10 → 6 | 0.2 → 2 | 65 → 65 | 770 → 808 | 11.9 → 12.4 | 21.7 → 18.7 |
| SELECT u.id, u.full_name AS fullName, u.email, u.platform_role AS platformRole, u.status,  | 11 → 4 | 0.2 → 2.5 | 6 → 6 | 655 → 978 | 109 → 163 | 121 → 183 |
| SELECT /*+ MAX_EXECUTION_TIME(300) */ COUNT(*) AS total FROM ( SELECT 1 FROM products p JO | 12 → 8 | 0.2 → 1.8 | 48 → 48 | 643 → 710 | 13.4 → 14.8 | 20.1 → 20 |
| SELECT COUNT(*) AS total FROM users u WHERE (u.full_name LIKE ? OR u.email LIKE ?) | 13 → 10 | 0.1 → 1.7 | 6 → 6 | 535 → 655 | 89.1 → 109 | 102 → 113 |

## T01, 4-clients

Statement time 557,669 → 52,739 ms; run 173.6 → 25.4 s; calls 1607 → 1659; analytics page median 46,357 → 2,782 ms, max 51,641 → 8,040 ms.

| Query | Rank | Share % | Calls | Total ms | Average ms | Max ms |
|---|--:|--:|--:|--:|--:|--:|
| Admin: events by type | 1 → 36 | 55.1 → 0 | 13 → 13 | 307,048 → 16.2 | 23,619 → 1.3 | 32,259 → 2.3 |
| Admin: sales by currency | 2 → 2 | 16.7 → 29.8 | 13 → 13 | 93,371 → 15,729 | 7,182 → 1,210 | 8,928 → 3,270 |
| Admin: orders by status | 3 → 1 | 16 → 35 | 13 → 13 | 89,254 → 18,464 | 6,866 → 1,420 | 10,184 → 4,177 |
| Admin: events by day | 4 → 42 | 7 → 0 | 13 → 13 | 39,224 → 10.1 | 3,017 → 0.8 | 7,786 → 2.3 |
| Merchant sales: top products | 5 → 3 | 1.7 → 13.3 | 26 → 26 | 9,647 → 7,023 | 371 → 270 | 2,779 → 1,941 |
| Merchant sales: by status | 6 → 11 | 1 → 1.4 | 26 → 26 | 5,555 → 747 | 214 → 28.7 | 3,703 → 172 |
| Merchant sales: totals | 7 → 9 | 0.7 → 2 | 26 → 26 | 3,688 → 1,075 | 142 → 41.3 | 1,508 → 282 |
| Merchant sales: daily | 8 → 6 | 0.6 → 2.4 | 26 → 26 | 3,142 → 1,280 | 121 → 49.2 | 888 → 356 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 9 → 5 | 0.2 → 2.6 | 52 → 52 | 994 → 1,394 | 19.1 → 26.8 | 38 → 50.1 |
| SELECT u.id, u.full_name AS fullName, u.email, u.platform_role AS platformRole, u.status,  | 10 → 4 | 0.2 → 2.7 | 6 → 6 | 916 → 1,410 | 153 → 235 | 195 → 281 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 11 → 8 | 0.2 → 2.3 | 65 → 65 | 846 → 1,192 | 13 → 18.3 | 29.1 → 30.9 |
| SELECT /*+ MAX_EXECUTION_TIME(300) */ COUNT(*) AS total FROM ( SELECT 1 FROM products p JO | 12 → 7 | 0.1 → 2.3 | 48 → 48 | 811 → 1,194 | 16.9 → 24.9 | 30.2 → 46.1 |
| SELECT COUNT(*) AS total FROM users u WHERE (u.full_name LIKE ? OR u.email LIKE ?) | 13 → 10 | 0.1 → 1.7 | 6 → 6 | 749 → 900 | 125 → 150 | 147 → 167 |

## T01, 8-clients

Statement time 680,740 → 76,326 ms; run 121.7 → 17.4 s; calls 1607 → 1659; analytics page median 51,745 → 4,022 ms, max 75,139 → 11,441 ms.

| Query | Rank | Share % | Calls | Total ms | Average ms | Max ms |
|---|--:|--:|--:|--:|--:|--:|
| Admin: events by type | 1 → 36 | 55 → 0 | 13 → 13 | 374,197 → 16.7 | 28,784 → 1.3 | 46,077 → 2 |
| Admin: sales by currency | 2 → 2 | 17.6 → 28.8 | 13 → 13 | 120,072 → 22,010 | 9,236 → 1,693 | 14,145 → 4,125 |
| Admin: orders by status | 3 → 1 | 16.2 → 36.5 | 13 → 13 | 110,188 → 27,828 | 8,476 → 2,141 | 12,112 → 5,819 |
| Admin: events by day | 4 → 42 | 5.1 → 0 | 13 → 13 | 34,900 → 11.8 | 2,685 → 0.9 | 7,127 → 1.7 |
| Merchant sales: top products | 5 → 3 | 2.1 → 12.5 | 26 → 26 | 14,566 → 9,525 | 560 → 366 | 3,975 → 2,330 |
| Merchant sales: daily | 6 → 7 | 1.1 → 2.5 | 26 → 26 | 7,309 → 1,879 | 281 → 72.3 | 3,998 → 485 |
| Merchant sales: totals | 7 → 8 | 0.8 → 2.2 | 26 → 26 | 5,168 → 1,669 | 199 → 64.2 | 1,929 → 443 |
| Merchant sales: by status | 8 → 11 | 0.6 → 1.3 | 26 → 26 | 4,134 → 1,008 | 159 → 38.8 | 1,337 → 252 |
| SELECT COUNT(*) AS total FROM users u WHERE (u.full_name LIKE ? OR u.email LIKE ?) | 9 → 10 | 0.3 → 2 | 6 → 6 | 1,750 → 1,561 | 292 → 260 | 763 → 297 |
| SELECT u.id, u.full_name AS fullName, u.email, u.platform_role AS platformRole, u.status,  | 10 → 4 | 0.2 → 2.8 | 6 → 6 | 1,381 → 2,165 | 230 → 361 | 311 → 421 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 11 → 5 | 0.2 → 2.8 | 52 → 52 | 1,312 → 2,158 | 25.2 → 41.5 | 53.5 → 67.8 |
| SELECT /*+ MAX_EXECUTION_TIME(300) */ COUNT(*) AS total FROM ( SELECT 1 FROM products p JO | 12 → 6 | 0.2 → 2.5 | 48 → 48 | 1,236 → 1,940 | 25.8 → 40.4 | 69.7 → 57.9 |
| WITH page AS ( SELECT /*+ JOIN_PREFIX(p) */ p.id, p.tenant_id, p.store_id, p.name, p.price | 13 → 9 | 0.2 → 2.1 | 65 → 65 | 1,032 → 1,607 | 15.9 → 24.7 | 30 → 40.4 |
