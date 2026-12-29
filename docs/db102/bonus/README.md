# Bonus: Elasticsearch search and Kibana dashboards

Matjari answers catalogue searches with Elasticsearch 9.6.0 and falls back to MySQL when Elasticsearch cannot be trusted. Kibana 9.6.0 shows the marketplace, the searches and the health of the system. Both run on one laptop, listen on `127.0.0.1` only, and only read the shared database.

- [Design](#design) · [Dashboards](#dashboards) · [Start and stop](#start-and-stop) · [Results](#results) · [Failure and recovery](#failure-and-recovery) · [Live demonstration](#live-demonstration) · [Text for the report](#text-for-the-report) · [Limits](#limits)

## Design

```mermaid
flowchart LR
    WEB["React website"] -->|"search"| API["Express API"]
    API -->|"1 · which products match, in what order"| ES[("Elasticsearch<br/>product index")]
    API -->|"2 · visible? price? stock? photo?"| DB[("MySQL 8.0.46<br/>source of truth")]
    API -.->|"fallback: whole search"| DB
    API --> RD[("Redis<br/>sessions, carts")]
    DB -->|"SELECT only: outbox rows,<br/>comparison every 5 min"| SYNC["Index sync<br/>inside the API"]
    SYNC --> ES
    API -->|"searches, samples every 5 s"| MET["Metrics export<br/>inside the API"]
    MET --> ESM[("Elasticsearch<br/>metric indexes")]
    ESM --> KB["Kibana<br/>three dashboards"]
```

**Who decides what.** Elasticsearch only proposes product IDs in an order. For every page MySQL then checks that the product, its store and its tenant are active, applies all filters again, and supplies price, stock, category and photo. A product that was hidden a moment ago cannot appear, even if the index does not know it yet. Checkout never uses Elasticsearch.

**When MySQL answers the whole search**

| Reason (administrators only) | Meaning |
|---|---|
| `unavailable` | Elasticsearch did not answer within 1.5 s, or is another cluster. It is asked again only after a background check succeeds, every 5 s |
| `not_synchronized` | The sync has not succeeded in the last 30 s, the whole index has not been compared since Elasticsearch was last away, or it holds a newer revision than MySQL |
| `short_text` | One or two characters: the index stores runs of three |

Shoppers see only how the text was compared (`matching`: `ranked`, `similar` or `exact`). Administrators see the engine and the reason on the Monitoring page and at `GET /api/admin/monitoring/search`.

**Index mapping** ([index.js](../../../apps/api/src/search/index.js)). `name` and `description` are stored four ways: standard words, Arabic stems, English stems, and runs of three characters. The last one finds the same products as `LIKE '%text%'`. Fuzzy matching is used only if the text itself occurs nowhere. Unknown fields are rejected.

**Synchronisation** ([sync.js](../../../apps/api/src/search/sync.js)). The project already wrote a `product_search_outbox` row in the same transaction as each product change. The existing worker claims and acknowledges those rows, which is not allowed on the shared database. The new sync therefore only reads:

1. Every 2 s it reads outbox rows it has not seen and loads the present state of those products.
2. At the start, after every loss of Elasticsearch and every 5 min it compares revision and checksum of all products. This also finds changes made directly in SQL. After an outage MySQL keeps answering until this comparison has succeeded.
3. A higher revision always wins, and each product has one fixed document ID, so repeats and delays cannot create duplicates or bring a deleted product back.
4. A rebuild fills a new index and then moves the name to it in one step, so searches continue.

Its database session is set to `TRANSACTION READ ONLY`, so MySQL refuses any write from it.

## Dashboards

| Dashboard | Shows | Source |
|---|---|---|
| [1: Marketplace overview](screenshots/matjari-overview.png) | Active products, products per category, store and store category, prices per currency, weekly events | Public products every 10 min; daily totals of migration 018 every hour |
| [2: Search monitoring](screenshots/matjari-search.png) | Volume, median and p95 time, errors, searches without results, engine and reason, frequent texts | One row per search |
| [3: Application and database](screenshots/matjari-system.png) | API rate, time and errors, connections, lock waits, deadlocks, Redis and Elasticsearch | The existing monitoring sampler, every 5 s |

Metrics are kept for 7 days. A value that was not measured stays empty. The 40 million events and 10 million orders are not copied. Accounts, addresses, tokens, orders and payments are never sent. A search text is kept only if it found products by their exact words, has at most 40 characters, and contains no `@` or run of four digits.

[dashboards.ndjson](../../../infrastructure/search/kibana/dashboards.ndjson) is the file to import; [build.mjs](../../../infrastructure/search/kibana/build.mjs) generates it.

## Start and stop

Needs Podman, Node 22 and about 3.5 GB of free disk and 3 GB of free memory. Run from the repository root.

```bash
MATJARI_SEARCH=1 bash apps/api/scripts/run-shared.sh read   # everything: Redis, Elasticsearch, Kibana, API, website
infrastructure/search/stack.sh login                        # Kibana address and read-only login, for your own screen; changes nothing
infrastructure/search/stack.sh status
infrastructure/search/stack.sh down                         # the data is kept
```

The website is at <http://127.0.0.1:15000>, Kibana at <https://localhost:15601>. The browser warns about the certificate, because `stack.sh` made its own authority (`~/.config/matjari-search/tls/ca.crt`). Without `MATJARI_SEARCH=1` the website works as before, with MySQL search.

The first start downloads 1.4 GB, creates certificates, passwords and three API keys (read the index, maintain the index, write metrics) in `~/.config/matjari-search`, builds the index and imports the dashboards. Import them again with `stack.sh dashboards`.

**Kibana login.** `stack.sh login` first checks the viewer account and then prints address, username and password, each on its own line. Copy them without spaces: `matjari_viewer` followed by a space is refused as "Username or password is incorrect". The account is created only on the first start. Later starts leave it alone, also when somebody disabled it or changed its password; `up` and `login` then name the problem. If that was not on purpose, `stack.sh repair-viewer` enables the account and sets its role and the stored password again.

On a machine with Docker, [compose.shared.yaml](../../../infrastructure/search/compose.shared.yaml) describes the same services; it was not run for this evidence.

## Results

### Checks on the shared catalogue

[shared-verification.json](evidence/shared-verification.json): **30 of 30** checks passed on 29 December 2026 against the site started with the one-line command above, on the real shared database. MySQL was only read. [verify-shared.mjs](../../../database/experiments/search-bonus/verify-shared.mjs) repeats them in about two minutes while the site runs.

| Check | Result |
|---|---|
| Start with the one-line command | Three complete starts with stopped containers: 44, 73 and 74 s until the first answer |
| Index against MySQL | 12,002 of 12,002 products equal, field by field |
| Elasticsearch against MySQL | 12 searches, all pages: same products, prices, stock and order |
| Dashboard 1 | Products per category, per store and prices per currency equal SQL |
| Event totals | 40,000,000 in Kibana and in `event_daily_counts`; all seven types and all 2,530 daily counts equal |
| Fallback | MySQL answered 1.2 s after Elasticsearch was stopped; 104 of 104 requests answered, slowest 1.8 s |
| Recovery | Elasticsearch answered again 32 s after its start |
| Repair | One missing, one wrong and one invented document in the local index were corrected before the index was used again |
| Outbox | All 12,004 rows identical in every column before and after: 12,001 pending, 3 delivered, no attempts, no leases. Products identical too |
| Dashboards | 13, 13 and 16 panels, none with an error or without data |

The event totals are compared with the daily counts, which are the source of the chart. The 40 million single events were not counted again, to spare the shared server.

This run found two faults, both corrected and covered by a test: page addresses such as `/products?q=lamp` answered 404 when opened directly, because the launcher builds the website in a folder below `~/.config`; and after an outage without product changes the index was used again before it had been compared.

### Checks with changes, on a private copy

[verification.json](evidence/verification.json): **43 of 43** end-to-end checks passed on a private copy of the catalogue: equal results for 15 searches, tenant isolation, visibility, photos, synchronisation, purchase, outage, recovery and rebuild. In that run, with the outbox read every 0.5 s, a change was searchable after about 0.4 to 0.5 s. With the normal setting allow about 2 s more.

### Speed

Same laptop, same 12,000 products and indexes as the shared server, same API, warm caches, engines taking turns, 60 requests each. The Elasticsearch times include the MySQL check of every product. In every row both engines returned **the same products in the same order**, so fuzzy matching plays no part. Median and p95 in ms; requests per second with 8 parallel clients.

| Search (matching products) | MySQL median / p95 | Elasticsearch median / p95 | MySQL req/s | Elasticsearch req/s | Second run, medians |
|---|---:|---:|---:|---:|---:|
| Very common word (first 1,500) | 34.6 / 46.4 | 13.5 / 20.8 | 144 | 263 | 30.7 vs 12.1 |
| Common word (345) | 29.2 / 48.6 | 9.3 / 15.2 | 110 | 300 | 28.5 vs 8.4 |
| Two words (345) | 29.8 / 57.1 | 9.1 / 13.9 | 113 | 306 | 29.1 vs 8.3 |
| Rare text (22) | 28.8 / 43.1 | 8.0 / 8.9 | 108 | 371 | 28.7 vs 6.9 |
| No match (0) | 19.3 / 31.3 | 13.2 / 20.3 | 209 | 314 | 15.7 vs 9.9 |
| Filtered: currency, price, in stock (15) | 15.4 / 22.6 | 8.6 / 10.9 | 285 | 394 | 18.9 vs 7.9 |
| Sorted by price (90) | 21.5 / 25.4 | 8.0 / 9.5 | 149 | 359 | 21.3 vs 7.3 |
| Inside one store (15) | 3.9 / 4.4 | 12.6 / 14.1 | 1202 | 403 | 3.8 vs 11.5 |

- Elasticsearch was faster for searches across the marketplace, and in every one of them in both runs.
- **MySQL was faster inside one store.** Its index leaves only a few products to read, while the Elasticsearch path still makes several calls.
- Both engines are far below the 2-second goal at this size. The gain today is mostly better matching. A larger catalogue was not measured.
- Elasticsearch needs more memory: its container held 1,329 MB, the MySQL container 570 MB, file cache included. Processor time per request is in the raw files.
- **No reproducible speed comparison exists for the shared server.** An informal observation of 391 demonstration searches showed similar medians (253 ms with Elasticsearch, 235 ms with MySQL). The searches were not paired and the raw data was not archived, so this is not benchmark evidence. Most of the time is the network to the database, which both paths need.
- Only Elasticsearch finds `cermic bowl` (345 products). MySQL finds none. This is a difference in meaning, not in speed, and is reported separately under `spelling`.

Raw data: [run 1](evidence/benchmark-run1.json), [run 2](evidence/benchmark-run2.json).

## Failure and recovery

The first drill, before the correction above: Elasticsearch was really stopped and started on 29 December 2026 while the read-only API served the shared catalogue. A second client asked for `desk lamp` every 2 seconds and got HTTP 200 all 77 times; the slowest answer took 2.1 s.

| Time | Event |
|---|---|
| 01:05:19 | `podman stop matjari-search-es` |
| 01:05:21 | First answer from MySQL, two seconds later |
| 01:06:10 | `podman start matjari-search-es` |
| 01:06:43 | Answers from Elasticsearch again, 33 s after the start. Nearly all of it is the start of Elasticsearch itself |

The [search dashboard](screenshots/matjari-search.png) shows the two later drills of the afternoon, at 15:06 and 15:09. The lab run also covers a server that accepts connections but stays silent: the first search waited 1.6 s, the next one 39 ms. It covers a product created during the outage as well: it was found through MySQL at once and in the index 0.8 s after the connection returned.

## Live demonstration

About four minutes. Start everything beforehand and open the website, the Monitoring page and dashboard 2.

1. **Relevance and typing errors.** Search `desk lamp`, then `cermic bowl`. The page says that the results have a similar spelling.
2. **Filters.** Choose USD and "Price low to high".
3. **Who answered.** As administrator open Monitoring, "Product search: Elasticsearch". Shoppers do not see this.
4. **Failure.** Run `podman stop matjari-search-es`. Search again: results still appear, with the note that they contain exactly the typed text. Monitoring says MySQL, "Elasticsearch does not answer".
5. **Recovery.** Run `podman start matjari-search-es`. After about half a minute Monitoring says Elasticsearch again.
6. **Kibana.** Dashboard 2 shows the switch to MySQL and back. Dashboard 3 shows Elasticsearch as unreachable for that time; those samples waited in the API and arrived afterwards. Dashboard 1 shows the catalogue.

`node database/experiments/search-bonus/traffic.mjs http://127.0.0.1:15000 60` sends real read-only searches so that the charts are not empty. Say in the video that these are demonstration requests.

A live product change needs write mode and the team's agreement. Without it, show that part with the lab:

```bash
# Copies the catalogue with SELECT only; everything after that stays on this computer.
database/experiments/search-bonus/lab.sh up
node database/experiments/search-bonus/verify.mjs
node database/experiments/search-bonus/benchmark.mjs
database/experiments/search-bonus/lab.sh down
```

## Text for the report

> Matjari uses Elasticsearch as a search index and keeps MySQL as the source of truth. A product change and its outbox row are committed in one transaction. A read-only process follows the outbox and regularly compares the whole catalogue with the index, so a missed event or a manual SQL change is repaired. Elasticsearch proposes and orders product IDs; MySQL checks tenant, store and product status and supplies price and stock for each result. If Elasticsearch is unreachable or the index is out of date, the API answers the same request with the MySQL search. On equal searches of 12,000 products Elasticsearch was faster across the marketplace and slower inside one store. Kibana shows catalogue, search and system measurements that the application records while it runs.

## Limits

- One Elasticsearch node without replicas, for a demonstration. A lost index is rebuilt from MySQL.
- During an outage results follow the exact text only, without ranking or tolerance for typing errors.
- After an Elasticsearch outage, an open list asks the shopper to restart the search instead of loading its next page. The same happens when a page is left open for a minute.
- The availability filter is applied in MySQL, because stock changes too often for the index. With a rare combination a page can hold fewer products than usual and still offer the next one.
- Names are ordered like in MySQL for the present catalogue. Unusual punctuation could be ordered differently.
- Search and API charts begin when the API starts with `MATJARI_SEARCH=1`. No older values were added.
- MySQL is on another laptop. When that connection drops, both engines wait for it: one search took 16 s during a short interruption at the first start, and the health page reported MySQL as down until the connection returned. Elasticsearch does not protect against an outage of MySQL.
- Live product changes were tested on the private copy only, because the shared database was not to be changed.
- The state of the MySQL replication could not be read with this account. The integration sends it no commands.
