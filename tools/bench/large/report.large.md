# WaveDB Large-Scale Benchmark Report (`large`)

## Environment & Run Metadata

| Property | Value |
|---|---|
| CPU | Apple M4 (10 cores) |
| Platform | `darwin-arm64` |
| Memory | 16 GiB |
| Runtime | Bun 1.5.1 |
| Git Commit | `89f5bfb` (dirty) |
| Timestamp | `2026-12-25T01:00:59.658Z` |
| Default Durability | `async` |
| Suites Run | `ingest`, `queries`, `oltp` |
| Total Wall Time | 508.75 s |

## Dataset Scale Summary

| Table / Parameter | Count |
|---|---:|
| Tier | `large` |
| `users` | 100,000 |
| `products` | 20,000 |
| `orders` | 1,000,000 |
| `order_items` (2/order) | 2,000,000 |
| `events` | 500,000 |
| **Total 5-Table Rows** | **3,620,000** |
| Op Scale / Sync Ops | 2× / 5,000 |
| MVCC Churn | 3 rounds × 200,000 rows |

## Key Ratios & Highlights

- **Peak bulk ingest**: **80,294 rows/s** (batch_async_100, 1094 B/row on disk)
- **Index write amplification (0 → 5 indexes)**: **4.00×** slower ingest (299,177 → 74,887 rows/s, disk amp **4.38×**)
- **PK lookup Zipfian vs Uniform**: **1.06×** (160,506 vs 151,316 ops/s; p99 0.262 ms vs 0.291 ms)
- **Keyset vs Deep OFFSET pagination**: **365.0×** faster (14,599 vs 40 ops/s; p50 0.067 ms vs 25.07 ms)
- **Async disjoint write scaling**: **2.97×** from w=1 (30,140 ops/s) to w=32 (89,644 ops/s)
- **Sync group-commit scaling**: **10.7×** from w=1 (282 ops/s) to w=32 (3,013 ops/s, 9.9 commits/fsync)
- **Serializable vs Snapshot throughput**: **91.8%** (36,754 vs 40,049 ops/s; conflicts 178 vs 198)
- **Hot-key atomic `inc(1)` vs `db.tx` RMW (w=16)**: **4.4×** faster (42,921 vs 9,803 ops/s)
- **MVCC point-lookup p99 (before → during churn → after vacuum+compact)**: **0.080 ms → 0.077 ms → 0.051 ms**
- **HTTP (`serve()`+`connect()`) vs Embedded point lookup**: **42,936** vs **146,494 ops/s** (p50 0.306 ms vs 0.104 ms)

## Suite: `ingest` — Ingest, Index Amplification, Upserts, Backfill & Cold Reopen

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| batch_async_100 | 1,000,000 | 1 | async | 80,294 rows/s | 12.45s | – | – | – | – | 316 MiB | 1.02 GiB (1094 B/r) | batchSize=100, 5-index orders |
| batch_async_1000 | 1,000,000 | 1 | async | 79,120 rows/s | 12.64s | – | – | – | – | 175 MiB | 1.02 GiB (1094 B/r) | batchSize=1000, 5-index orders |
| batch_async_5000 | 1,000,000 | 1 | async | 76,354 rows/s | 13.10s | – | – | – | – | 329 MiB | 1010 MiB (1059 B/r) | batchSize=5000, 5-index orders |
| batch_sync_1000 | 1,000,000 | 1 | sync | 51,133 rows/s | 19.56s | – | – | – | – | 413 MiB | 1.04 GiB (1115 B/r) | 1.0 c/fsync; batchSize=1000, durable sync |
| batch_sync_5000 | 1,000,000 | 1 | sync | 61,626 rows/s | 16.23s | – | – | – | – | 320 MiB | 1.01 GiB (1089 B/r) | 1.0 c/fsync; batchSize=5000, durable sync |
| idx_amp_0idx | 1,000,000 | 1 | async | 299,177 rows/s | 3.34s | – | – | – | – | 374 MiB | 237 MiB (248 B/r) | PK only (0 secondary indexes) |
| idx_amp_1idx | 1,000,000 | 1 | async | 161,017 rows/s | 6.21s | – | – | – | – | 35 MiB | 375 MiB (393 B/r) | PK + 1 secondary index (user_id) |
| idx_amp_5idx | 1,000,000 | 1 | async | 74,887 rows/s | 13.35s | – | – | – | – | 157 MiB | 1.01 GiB (1086 B/r) | PK + 2 secondary + 1 unique + 2 composite |
| wide_text_128B | 262,144 | 1 | async | 188,340 rows/s · 23.0 MB/s | 1.39s | – | – | – | – | 255 MiB | 109 MiB (435 B/r) | 32.0 MB total text payload |
| wide_blob_128B | 262,144 | 1 | async | 228,915 rows/s · 27.9 MB/s | 1.15s | – | – | – | – | 260 MiB | 109 MiB (435 B/r) | 32.0 MB total BLOB payload |
| wide_text_1KB | 32,768 | 1 | async | 144,229 rows/s · 140.8 MB/s | 0.23s | – | – | – | – | 304 MiB | 64.0 MiB (2048 B/r) | 32.0 MB total text payload |
| wide_blob_1KB | 32,768 | 1 | async | 187,024 rows/s · 182.6 MB/s | 0.18s | – | – | – | – | 322 MiB | 64.0 MiB (2048 B/r) | 32.0 MB total BLOB payload |
| wide_text_8KB | 4,096 | 1 | async | 85,423 rows/s · 667.4 MB/s | 0.05s | – | – | – | – | 370 MiB | 64.0 MiB (16386 B/r) | 32.0 MB total text payload |
| wide_blob_8KB | 4,096 | 1 | async | 59,109 rows/s · 461.8 MB/s | 0.07s | – | – | – | – | 374 MiB | 64.0 MiB (16386 B/r) | 32.0 MB total BLOB payload |
| wide_text_64KB | 512 | 1 | async | 14,174 rows/s · 885.9 MB/s | 0.04s | – | – | – | – | 393 MiB | 64.0 MiB (131085 B/r) | 32.0 MB total text payload |
| wide_blob_64KB | 512 | 1 | async | 7,852 rows/s · 490.7 MB/s | 0.07s | – | – | – | – | 407 MiB | 64.0 MiB (131085 B/r) | 32.0 MB total BLOB payload |
| upsert_do_update_50_50 | 750,000 | 1 | async | 78,763 rows/s | 6.35s | – | – | – | – | 443 MiB | 375 MiB (525 B/r) | 50% conflict / 50% new on base=500000 |
| upsert_do_nothing_50_50 | 750,000 | 1 | async | 105,998 rows/s | 4.72s | – | – | – | – | 297 MiB | 749 MiB (1048 B/r) | 50% conflict / 50% new on base=500000 |
| secondary_index_backfill | 1,000,000 | 1 | async | 926,014 rows/s | 1.08s | – | – | – | – | 688 MiB | 396 MiB (415 B/r) | EXPLAIN verified: SEARCH orders_0idx AS orders_0idx USING INDEX orders_0idx_user_id_idx (user_id=?) |
| cold_reopen | 3,620,000 | 1 | async | 0 ops/s | 2.41s | 2405.4 | 2405.4 | 2405.4 | 2405.4 | 488 MiB | 976 MiB (283 B/r) | – |
| cold_first_point_lookup | 3,620,000 | 1 | async | 440 ops/s | 0.00s | 2.27 | 2.27 | 2.27 | 2.27 | – | – | – |
| cold_first_range_scan_100 | 3,620,000 | 1 | async | 1,378 ops/s | 0.00s | 0.726 | 0.726 | 0.726 | 0.726 | – | – | – |

## Suite: `queries` — Indexed Queries, Pagination, JOINs, API Layers & Aggregations

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| seed_relational_db | 3,620,000 | 1 | async | 47,436 rows/s | 76.31s | – | – | – | – | 519 MiB | 1.20 GiB (356 B/r) | users=100000 orders=1000000 items=2000000 |
| explain_index_verification | 1,000,000 | 1 | async | 6,723 ops/s | 0.00s | – | – | – | – | 143 MiB | 1.20 GiB (1287 B/r) | 4/4 index plans verified |
| point_pk_uniform | 1,000,000 | 1 | async | 36,571 rows/s | 0.55s | 0.027 | 0.031 | 0.036 | 0.144 | 143 MiB | 1.20 GiB (1287 B/r) | – |
| point_unique_ref_uniform | 1,000,000 | 1 | async | 28,172 rows/s | 0.71s | 0.031 | 0.039 | 0.152 | 0.213 | 144 MiB | 1.20 GiB (1287 B/r) | – |
| point_composite_user_created_uniform | 1,000,000 | 1 | async | 21,424 rows/s | 0.93s | 0.035 | 0.161 | 0.167 | 0.213 | 145 MiB | 1.20 GiB (1287 B/r) | – |
| point_pk_uniform | 1,000,000 | 16 | async | 151,316 rows/s | 0.13s | 0.101 | 0.168 | 0.291 | 0.413 | 146 MiB | 1.20 GiB (1287 B/r) | – |
| point_unique_ref_uniform | 1,000,000 | 16 | async | 132,174 rows/s | 0.15s | 0.114 | 0.195 | 0.316 | 0.449 | 146 MiB | 1.20 GiB (1287 B/r) | – |
| point_composite_user_created_uniform | 1,000,000 | 16 | async | 90,430 rows/s | 0.22s | 0.133 | 0.519 | 0.817 | 1.04 | 164 MiB | 1.20 GiB (1287 B/r) | – |
| point_pk_zipf | 1,000,000 | 1 | async | 38,082 rows/s | 0.53s | 0.026 | 0.030 | 0.033 | 0.105 | 164 MiB | 1.20 GiB (1287 B/r) | – |
| point_unique_ref_zipf | 1,000,000 | 1 | async | 31,425 rows/s | 0.64s | 0.031 | 0.036 | 0.040 | 0.119 | 164 MiB | 1.20 GiB (1287 B/r) | – |
| point_composite_user_created_zipf | 1,000,000 | 1 | async | 27,845 rows/s | 0.72s | 0.033 | 0.040 | 0.165 | 0.186 | 165 MiB | 1.20 GiB (1287 B/r) | – |
| point_pk_zipf | 1,000,000 | 16 | async | 160,506 rows/s | 0.12s | 0.097 | 0.160 | 0.262 | 0.420 | 165 MiB | 1.20 GiB (1287 B/r) | – |
| point_unique_ref_zipf | 1,000,000 | 16 | async | 139,125 rows/s | 0.14s | 0.109 | 0.187 | 0.295 | 0.410 | 165 MiB | 1.20 GiB (1287 B/r) | – |
| point_composite_user_created_zipf | 1,000,000 | 16 | async | 125,391 rows/s | 0.16s | 0.117 | 0.216 | 0.394 | 0.725 | 165 MiB | 1.20 GiB (1287 B/r) | – |
| sec_orders_by_user_id | 1,000,000 | 1 | async | 93,353 rows/s | 0.43s | 0.073 | 0.219 | 0.251 | 0.358 | 165 MiB | 1.20 GiB (1287 B/r) | ~10.0 rows/op |
| sec_users_by_region_limit100 | 100,000 | 1 | async | 250,398 rows/s | 1.60s | 0.397 | 0.412 | 0.437 | 0.640 | 165 MiB | 1.20 GiB (12874 B/r) | 10% selectivity, LIMIT 100 |
| sec_orders_by_status_limit100 | 1,000,000 | 1 | async | 313,758 rows/s | 1.27s | 0.318 | 0.328 | 0.338 | 0.501 | 165 MiB | 1.20 GiB (1287 B/r) | 20% selectivity, LIMIT 100 |
| sec_orders_status_full_scan | 1,000,000 | 1 | async | 343,023 rows/s | 0.58s | – | – | – | – | 192 MiB | 1.20 GiB (1287 B/r) | – |
| range_pk_100 | 1,000,000 | 1 | async | 840,624 rows/s | 0.48s | 0.117 | 0.128 | 0.140 | 0.542 | 194 MiB | 1.20 GiB (1287 B/r) | – |
| range_pk_1000 | 1,000,000 | 1 | async | 1,161,249 rows/s | 3.44s | 0.852 | 0.882 | 1.12 | 1.98 | 208 MiB | 1.20 GiB (1287 B/r) | – |
| range_reverse_desc_top50 | 1,000,000 | 1 | async | 725,390 rows/s | 0.28s | 0.067 | 0.075 | 0.087 | 0.208 | 205 MiB | 1.20 GiB (1287 B/r) | – |
| pagination_keyset_limit50 | 1,000,000 | 1 | async | 729,947 rows/s | 0.07s | 0.067 | 0.076 | 0.086 | 0.218 | 205 MiB | 1.20 GiB (1287 B/r) | cursor=49999 |
| pagination_offset_50000_limit50 | 1,000,000 | 1 | async | 2,004 rows/s | 2.49s | 25.07 | 25.50 | 26.25 | 26.25 | 217 MiB | 1.20 GiB (1287 B/r) | offset=50000 |
| join_2way_orders_users_region_limit100 | 1,000,000 | 1 | async | 228,992 rows/s | 0.44s | 0.435 | 0.449 | 0.482 | 0.549 | 208 MiB | 1.20 GiB (1287 B/r) | – |
| join_2way_full_group_by_region | 1,000,000 | 1 | async | 292,675 rows/s | 3.42s | – | – | – | – | 208 MiB | 1.20 GiB (1287 B/r) | – |
| join_3way_items_orders_products | 2,000,000 | 1 | async | 8,539 rows/s | 0.23s | 0.202 | 0.339 | 0.375 | 0.565 | 208 MiB | 1.20 GiB (644 B/r) | – |
| api_builder_select_user_orders | 1,000,000 | 1 | async | 125,150 rows/s | 0.16s | 0.073 | 0.099 | 0.235 | 0.252 | 208 MiB | 1.20 GiB (1287 B/r) | – |
| api_relational_findmany_with_users | 1,000,000 | 1 | async | 91,779 rows/s | 0.22s | 0.108 | 0.118 | 0.134 | 0.425 | 209 MiB | 1.20 GiB (1287 B/r) | – |
| api_tagged_sql_user_orders | 1,000,000 | 1 | async | 134,569 rows/s | 0.15s | 0.073 | 0.084 | 0.091 | 0.333 | 209 MiB | 1.20 GiB (1287 B/r) | – |
| api_raw_execute_user_orders | 1,000,000 | 1 | async | 137,381 rows/s | 0.15s | 0.072 | 0.083 | 0.097 | 0.197 | 209 MiB | 1.20 GiB (1287 B/r) | – |
| agg_full_summary_stats | 1,000,000 | 1 | async | 2,383,712 rows/s | 0.42s | – | – | – | – | 209 MiB | 1.20 GiB (1287 B/r) | – |
| agg_group_by_status | 1,000,000 | 1 | async | 2,079,474 rows/s | 0.48s | – | – | – | – | 209 MiB | 1.20 GiB (1287 B/r) | – |
| agg_group_by_user_having_gt_9 | 1,000,000 | 1 | async | 1,731,145 rows/s | 0.58s | – | – | – | – | 209 MiB | 1.20 GiB (1287 B/r) | – |
| agg_count_distinct_user_id | 1,000,000 | 1 | async | 2,184,379 rows/s | 0.46s | – | – | – | – | 174 MiB | 1.20 GiB (1287 B/r) | – |
| filter_json_get_users_country | 100,000 | 1 | async | 834,696 rows/s | 0.12s | – | – | – | – | 174 MiB | 1.20 GiB (12874 B/r) | – |
| filter_like_prefix_products_sku | 20,000 | 1 | async | 1,448,694 rows/s | 0.01s | – | – | – | – | 174 MiB | 1.20 GiB (64371 B/r) | – |

## Suite: `oltp` — Concurrent OLTP, YCSB Workloads, Contention, MVCC Lifecycle & HTTP

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| ycsb_a_50r_50u_zipf_w8 | 3,120,000 | 8 | async | 92,525 ops/s | 0.11s | 0.074 | 0.166 | 0.288 | 0.460 | 209 MiB | 716 MiB (241 B/r) | 167 conflicts; Zipfian theta=0.99 |
| ycsb_a_50r_50u_zipf_w32 | 3,120,000 | 32 | async | 97,830 ops/s | 0.10s | 0.239 | 0.843 | 1.26 | 2.24 | 209 MiB | 718 MiB (241 B/r) | 433 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w8 | 3,120,000 | 8 | async | 87,907 ops/s | 0.11s | 0.065 | 0.108 | 0.181 | 10.96 | 211 MiB | 782 MiB (263 B/r) | 2 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w32 | 3,120,000 | 32 | async | 118,509 ops/s | 0.08s | 0.205 | 0.418 | 0.768 | 16.73 | 213 MiB | 809 MiB (272 B/r) | 5 conflicts; Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w8 | 3,120,000 | 8 | async | 110,400 ops/s | 0.09s | 0.068 | 0.110 | 0.152 | 0.361 | 214 MiB | 809 MiB (272 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w32 | 3,120,000 | 32 | async | 159,600 ops/s | 0.06s | 0.186 | 0.403 | 0.519 | 0.732 | 216 MiB | 809 MiB (272 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_uniform_w8 | 3,120,000 | 8 | async | 110,263 ops/s | 0.09s | 0.069 | 0.108 | 0.149 | 0.324 | 216 MiB | 809 MiB (272 B/r) | Uniform |
| ycsb_c_100r_uniform_w32 | 3,120,000 | 32 | async | 159,525 ops/s | 0.06s | 0.195 | 0.383 | 0.574 | 1.11 | 214 MiB | 809 MiB (272 B/r) | Uniform |
| ycsb_d_read_latest_w8 | 3,120,000 | 8 | async | 83,815 ops/s | 0.07s | 0.091 | 0.145 | 0.225 | 0.387 | 217 MiB | 809 MiB (272 B/r) | 5% append / 95% read recent |
| ycsb_d_read_latest_w32 | 3,120,000 | 32 | async | 119,087 ops/s | 0.05s | 0.259 | 0.508 | 0.728 | 1.31 | 220 MiB | 809 MiB (272 B/r) | 5% append / 95% read recent |
| ycsb_f_order_placement_tx_w8 | 3,120,000 | 8 | async | 21,718 ops/s | 0.09s | 0.313 | 0.587 | 1.83 | 5.16 | 241 MiB | 725 MiB (244 B/r) | 141 conflicts; OCC retries=0 |
| disjoint_writes_async_w1 | 1,000 | 1 | async | 30,140 ops/s | 0.27s | 0.032 | 0.038 | 0.043 | 0.114 | 241 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w4 | 1,000 | 4 | async | 84,099 ops/s | 0.10s | 0.045 | 0.064 | 0.089 | 0.302 | 241 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w8 | 1,000 | 8 | async | 82,003 ops/s | 0.10s | 0.089 | 0.183 | 0.261 | 0.420 | 241 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w16 | 1,000 | 16 | async | 87,106 ops/s | 0.09s | 0.158 | 0.429 | 0.589 | 0.807 | 241 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w32 | 1,000 | 32 | async | 89,644 ops/s | 0.09s | 0.286 | 0.890 | 1.27 | 1.67 | 241 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_sync_w1 | 1,000 | 1 | sync | 282 ops/s | 17.71s | 3.99 | 4.07 | 4.50 | 10.09 | 241 MiB | 64.0 MiB (67109 B/r) | 1.0 c/fsync; group commit sync |
| disjoint_writes_sync_w8 | 1,000 | 8 | sync | 2,765 ops/s | 1.81s | 3.00 | 4.75 | 7.04 | 9.68 | 87 MiB | 64.0 MiB (67109 B/r) | 7.5 c/fsync; group commit sync |
| disjoint_writes_sync_w32 | 1,000 | 32 | sync | 3,013 ops/s | 1.66s | 8.75 | 24.58 | 33.55 | 41.27 | 87 MiB | 64.0 MiB (67109 B/r) | 9.9 c/fsync; group commit sync |
| disjoint_writes_sync_w64 | 1,024 | 64 | sync | 2,944 ops/s | 1.70s | 16.87 | 55.95 | 74.43 | 91.45 | 87 MiB | 64.0 MiB (65536 B/r) | 9.9 c/fsync; group commit sync |
| isolation_snapshot_w8 | 270,000 | 8 | async | 40,049 ops/s | 0.07s | 0.128 | 0.257 | 1.32 | 5.95 | 37 MiB | 211 MiB (821 B/r) | snapshot; 198 conflicts; isolation=snapshot |
| isolation_serializable_w8 | 270,000 | 8 | async | 36,754 ops/s | 0.08s | 0.125 | 0.241 | 1.36 | 8.80 | 38 MiB | 211 MiB (821 B/r) | serializable; 178 conflicts; isolation=serializable |
| hotkey_tx_rmw_w1 | 1 | 1 | async | 16,067 ops/s | 0.06s | 0.059 | 0.082 | 0.103 | 0.358 | 37 MiB | 64.0 MiB (67108864 B/r) | db.tx RMW with OCC retry |
| hotkey_tx_rmw_w8 | 1 | 8 | async | 11,032 ops/s | 0.09s | 0.060 | 0.086 | 10.56 | 67.88 | 38 MiB | 64.0 MiB (67108864 B/r) | 107 conflicts; db.tx RMW with OCC retry |
| hotkey_tx_rmw_w16 | 1 | 16 | async | 9,803 ops/s | 0.10s | 0.061 | 0.120 | 53.29 | 80.35 | 38 MiB | 64.0 MiB (67108864 B/r) | 200 conflicts; db.tx RMW with OCC retry |
| hotkey_atomic_inc_w1 | 1 | 1 | async | 21,834 ops/s | 0.05s | 0.042 | 0.067 | 0.075 | 0.124 | 38 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w8 | 1 | 8 | async | 50,359 ops/s | 0.02s | 0.154 | 0.298 | 0.490 | 0.665 | 38 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w16 | 1 | 16 | async | 42,921 ops/s | 0.02s | 0.301 | 0.848 | 1.20 | 1.42 | 38 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| mvcc_before_point_lookup | 3,120,000 | 1 | async | 31,672 ops/s | 0.01s | 0.029 | 0.035 | 0.080 | 0.158 | 134 MiB | 995 MiB | – |
| mvcc_before_range_scan_100 | 3,120,000 | 1 | async | 8,173 ops/s | 0.01s | 0.121 | 0.129 | 0.132 | 0.132 | – | – | – |
| mvcc_churn_under_snapshot | 3,120,000 | 1 | async | 89,514 rows/s | 6.70s | – | – | – | – | – | – | disk 1043.8MB -> 838.9MB |
| mvcc_during_point_lookup | 3,120,000 | 1 | async | 29,116 ops/s | 0.01s | 0.030 | 0.050 | 0.077 | 0.081 | 325 MiB | 806 MiB | – |
| mvcc_during_range_scan_100 | 3,120,000 | 1 | async | 6,621 ops/s | 0.01s | 0.133 | 0.214 | 0.221 | 0.221 | – | – | – |
| mvcc_vacuum | 3,120,000 | 1 | async | 277,126 rows/s | 2.17s | – | – | – | – | 339 MiB | 847 MiB (285 B/r) | removed 600000 dead versions |
| mvcc_compact | 3,120,000 | 1 | async | 0 ops/s | 2.81s | – | – | – | – | 581 MiB | 1.16 GiB (400 B/r) | reclaimed 0.00 MB |
| mvcc_after_point_lookup | 3,120,000 | 1 | async | 35,667 ops/s | 0.01s | 0.026 | 0.032 | 0.051 | 0.057 | 581 MiB | 1.16 GiB | – |
| mvcc_after_range_scan_100 | 3,120,000 | 1 | async | 7,058 ops/s | 0.01s | 0.136 | 0.177 | 0.185 | 0.185 | – | – | – |
| transport_embedded_point_lookup_w1 | 270,000 | 1 | async | 33,445 ops/s | 0.03s | 0.028 | 0.039 | 0.096 | 0.157 | 616 MiB | 211 MiB (821 B/r) | – |
| transport_embedded_point_lookup_w16 | 270,000 | 16 | async | 146,494 ops/s | 0.01s | 0.104 | 0.167 | 0.588 | 0.628 | 616 MiB | 211 MiB (821 B/r) | – |
| transport_embedded_mixed_90_10_w1 | 270,000 | 1 | async | 31,241 ops/s | 0.03s | 0.029 | 0.045 | 0.065 | 0.330 | 616 MiB | 211 MiB (821 B/r) | – |
| transport_embedded_mixed_90_10_w16 | 270,000 | 16 | async | 136,347 ops/s | 0.01s | 0.108 | 0.210 | 0.414 | 0.431 | 617 MiB | 211 MiB (821 B/r) | – |
| transport_embedded_tx_w1 | 270,000 | 1 | async | 12,499 ops/s | 0.03s | 0.076 | 0.094 | 0.158 | 0.298 | 617 MiB | 211 MiB (821 B/r) | – |
| transport_embedded_tx_w16 | 270,000 | 16 | async | 54,649 ops/s | 0.01s | 0.267 | 0.470 | 0.585 | 0.740 | 617 MiB | 211 MiB (821 B/r) | – |
| transport_http_point_lookup_w1 | 270,000 | 1 | async | 10,524 ops/s | 0.10s | 0.078 | 0.144 | 0.255 | 0.645 | 620 MiB | 211 MiB (821 B/r) | – |
| transport_http_point_lookup_w16 | 270,000 | 16 | async | 42,936 ops/s | 0.02s | 0.306 | 0.699 | 1.40 | 1.46 | 620 MiB | 211 MiB (821 B/r) | – |
| transport_http_mixed_90_10_w1 | 270,000 | 1 | async | 13,534 ops/s | 0.07s | 0.070 | 0.093 | 0.120 | 0.387 | 621 MiB | 211 MiB (821 B/r) | – |
| transport_http_mixed_90_10_w16 | 270,000 | 16 | async | 45,169 ops/s | 0.02s | 0.297 | 0.678 | 1.09 | 1.20 | 621 MiB | 211 MiB (821 B/r) | – |
| transport_http_tx_w1 | 270,000 | 1 | async | 4,247 ops/s | 0.09s | 0.225 | 0.287 | 0.511 | 0.678 | 622 MiB | 211 MiB (821 B/r) | – |
| transport_http_tx_w16 | 270,000 | 16 | async | 12,485 ops/s | 0.03s | 1.23 | 1.93 | 2.45 | 2.71 | 623 MiB | 211 MiB (821 B/r) | – |

---
_Generated by `tools/bench/large/run.ts` — reproduce with `bun tools/bench/large/run.ts --scale large --durability async --suite ingest,queries,oltp`._
