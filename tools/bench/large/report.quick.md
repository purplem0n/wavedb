# WaveDB Large-Scale Benchmark Report (`quick`)

## Environment & Run Metadata

| Property | Value |
|---|---|
| CPU | Apple M4 (10 cores) |
| Platform | `darwin-arm64` |
| Memory | 16 GiB |
| Runtime | Bun 1.5.1 |
| Git Commit | `89f5bfb` (dirty) |
| Timestamp | `2026-12-25T00:55:18.659Z` |
| Default Durability | `async` |
| Suites Run | `ingest`, `queries`, `oltp` |
| Total Wall Time | 33.88 s |

## Dataset Scale Summary

| Table / Parameter | Count |
|---|---:|
| Tier | `quick` |
| `users` | 5,000 |
| `products` | 1,000 |
| `orders` | 50,000 |
| `order_items` (2/order) | 100,000 |
| `events` | 25,000 |
| **Total 5-Table Rows** | **181,000** |
| Op Scale / Sync Ops | 0.15× / 1,000 |
| MVCC Churn | 2 rounds × 10,000 rows |

## Key Ratios & Highlights

- **Peak bulk ingest**: **122,454 rows/s** (batch_async_1000, 1342 B/row on disk)
- **Index write amplification (0 → 5 indexes)**: **2.91×** slower ingest (363,956 → 125,129 rows/s, disk amp **1.00×**)
- **PK lookup Zipfian vs Uniform**: **1.09×** (185,719 vs 170,291 ops/s; p99 0.340 ms vs 0.313 ms)
- **Keyset vs Deep OFFSET pagination**: **310.2×** faster (16,441 vs 53 ops/s; p50 0.059 ms vs 18.59 ms)
- **Async disjoint write scaling**: **2.42×** from w=1 (28,398 ops/s) to w=4 (68,686 ops/s)
- **Sync group-commit scaling**: **9.6×** from w=1 (249 ops/s) to w=32 (2,390 ops/s, 9.9 commits/fsync)
- **Serializable vs Snapshot throughput**: **296.4%** (30,201 vs 10,188 ops/s; conflicts 19 vs 32)
- **Hot-key atomic `inc(1)` vs `db.tx` RMW (w=16)**: **15.4×** faster (32,519 vs 2,108 ops/s)
- **MVCC point-lookup p99 (before → during churn → after vacuum+compact)**: **0.048 ms → 0.056 ms → 0.050 ms**
- **HTTP (`serve()`+`connect()`) vs Embedded point lookup**: **18,297** vs **167,997 ops/s** (p50 0.461 ms vs 0.091 ms)

## Suite: `ingest` — Ingest, Index Amplification, Upserts, Backfill & Cold Reopen

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| batch_async_100 | 50,000 | 1 | async | 114,258 rows/s | 0.44s | – | – | – | – | 84 MiB | 64.0 MiB (1342 B/r) | batchSize=100, 5-index orders |
| batch_async_1000 | 50,000 | 1 | async | 122,454 rows/s | 0.41s | – | – | – | – | 41 MiB | 64.0 MiB (1342 B/r) | batchSize=1000, 5-index orders |
| batch_async_5000 | 50,000 | 1 | async | 117,736 rows/s | 0.42s | – | – | – | – | 60 MiB | 64.0 MiB (1342 B/r) | batchSize=5000, 5-index orders |
| batch_sync_1000 | 50,000 | 1 | sync | 83,596 rows/s | 0.60s | – | – | – | – | 61 MiB | 64.0 MiB (1342 B/r) | 1.0 c/fsync; batchSize=1000, durable sync |
| batch_sync_5000 | 50,000 | 1 | sync | 106,448 rows/s | 0.47s | – | – | – | – | 61 MiB | 64.0 MiB (1342 B/r) | 1.0 c/fsync; batchSize=5000, durable sync |
| idx_amp_0idx | 50,000 | 1 | async | 363,956 rows/s | 0.14s | – | – | – | – | 59 MiB | 64.0 MiB (1342 B/r) | PK only (0 secondary indexes) |
| idx_amp_1idx | 50,000 | 1 | async | 275,398 rows/s | 0.18s | – | – | – | – | 61 MiB | 64.0 MiB (1342 B/r) | PK + 1 secondary index (user_id) |
| idx_amp_5idx | 50,000 | 1 | async | 125,129 rows/s | 0.40s | – | – | – | – | 61 MiB | 64.0 MiB (1342 B/r) | PK + 2 secondary + 1 unique + 2 composite |
| wide_text_128B | 131,072 | 1 | async | 234,832 rows/s · 28.7 MB/s | 0.56s | – | – | – | – | 95 MiB | 64.0 MiB (512 B/r) | 16.0 MB total text payload |
| wide_blob_128B | 131,072 | 1 | async | 310,400 rows/s · 37.9 MB/s | 0.42s | – | – | – | – | 95 MiB | 64.0 MiB (512 B/r) | 16.0 MB total BLOB payload |
| wide_text_1KB | 16,384 | 1 | async | 153,388 rows/s · 149.8 MB/s | 0.11s | – | – | – | – | 121 MiB | 64.0 MiB (4096 B/r) | 16.0 MB total text payload |
| wide_blob_1KB | 16,384 | 1 | async | 179,893 rows/s · 175.7 MB/s | 0.09s | – | – | – | – | 115 MiB | 64.0 MiB (4096 B/r) | 16.0 MB total BLOB payload |
| wide_text_8KB | 2,048 | 1 | async | 70,504 rows/s · 550.8 MB/s | 0.03s | – | – | – | – | 83 MiB | 64.0 MiB (32771 B/r) | 16.0 MB total text payload |
| wide_blob_8KB | 2,048 | 1 | async | 42,047 rows/s · 328.5 MB/s | 0.05s | – | – | – | – | 84 MiB | 64.0 MiB (32771 B/r) | 16.0 MB total BLOB payload |
| wide_text_64KB | 256 | 1 | async | 13,405 rows/s · 837.8 MB/s | 0.02s | – | – | – | – | 115 MiB | 64.0 MiB (262169 B/r) | 16.0 MB total text payload |
| wide_blob_64KB | 256 | 1 | async | 6,144 rows/s · 384.0 MB/s | 0.04s | – | – | – | – | 135 MiB | 64.0 MiB (262169 B/r) | 16.0 MB total BLOB payload |
| upsert_do_update_50_50 | 37,500 | 1 | async | 130,404 rows/s | 0.19s | – | – | – | – | 96 MiB | 64.0 MiB (1790 B/r) | 50% conflict / 50% new on base=25000 |
| upsert_do_nothing_50_50 | 37,500 | 1 | async | 195,735 rows/s | 0.13s | – | – | – | – | 95 MiB | 64.0 MiB (1790 B/r) | 50% conflict / 50% new on base=25000 |
| secondary_index_backfill | 50,000 | 1 | async | 1,179,089 rows/s | 0.04s | – | – | – | – | 95 MiB | 64.0 MiB (1342 B/r) | EXPLAIN verified: SEARCH orders_0idx AS orders_0idx USING INDEX orders_0idx_user_id_idx (user_id=?) |
| cold_reopen | 181,000 | 1 | async | 1 ops/s | 0.70s | 696.7 | 696.7 | 696.7 | 696.7 | 222 MiB | 92.5 MiB (536 B/r) | – |
| cold_first_point_lookup | 181,000 | 1 | async | 818 ops/s | 0.00s | 1.22 | 1.22 | 1.22 | 1.22 | – | – | – |
| cold_first_range_scan_100 | 181,000 | 1 | async | 2,240 ops/s | 0.00s | 0.447 | 0.447 | 0.447 | 0.447 | – | – | – |

## Suite: `queries` — Indexed Queries, Pagination, JOINs, API Layers & Aggregations

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| seed_relational_db | 181,000 | 1 | async | 79,888 rows/s | 2.27s | – | – | – | – | 222 MiB | 92.5 MiB (536 B/r) | users=5000 orders=50000 items=100000 |
| explain_index_verification | 50,000 | 1 | async | 6,174 ops/s | 0.00s | – | – | – | – | 222 MiB | 92.5 MiB (1940 B/r) | 4/4 index plans verified |
| point_pk_uniform | 50,000 | 1 | async | 39,789 rows/s | 0.04s | 0.024 | 0.031 | 0.043 | 0.064 | 224 MiB | 92.5 MiB (1940 B/r) | – |
| point_unique_ref_uniform | 50,000 | 1 | async | 37,533 rows/s | 0.04s | 0.026 | 0.032 | 0.036 | 0.073 | 227 MiB | 92.5 MiB (1940 B/r) | – |
| point_composite_user_created_uniform | 50,000 | 1 | async | 34,743 rows/s | 0.04s | 0.028 | 0.034 | 0.042 | 0.052 | 230 MiB | 92.5 MiB (1940 B/r) | – |
| point_pk_uniform | 50,000 | 16 | async | 170,291 rows/s | 0.01s | 0.090 | 0.162 | 0.313 | 0.345 | 230 MiB | 92.5 MiB (1940 B/r) | – |
| point_unique_ref_uniform | 50,000 | 16 | async | 155,666 rows/s | 0.01s | 0.102 | 0.172 | 0.213 | 0.241 | 231 MiB | 92.5 MiB (1940 B/r) | – |
| point_composite_user_created_uniform | 50,000 | 16 | async | 153,508 rows/s | 0.01s | 0.102 | 0.168 | 0.423 | 0.482 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_pk_zipf | 50,000 | 1 | async | 42,303 rows/s | 0.04s | 0.023 | 0.028 | 0.034 | 0.042 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_unique_ref_zipf | 50,000 | 1 | async | 38,567 rows/s | 0.04s | 0.025 | 0.031 | 0.038 | 0.053 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_composite_user_created_zipf | 50,000 | 1 | async | 37,000 rows/s | 0.04s | 0.026 | 0.032 | 0.037 | 0.049 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_pk_zipf | 50,000 | 16 | async | 185,719 rows/s | 0.01s | 0.084 | 0.141 | 0.340 | 0.390 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_unique_ref_zipf | 50,000 | 16 | async | 174,801 rows/s | 0.01s | 0.095 | 0.144 | 0.164 | 0.178 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| point_composite_user_created_zipf | 50,000 | 16 | async | 167,464 rows/s | 0.01s | 0.094 | 0.156 | 0.187 | 0.211 | 232 MiB | 92.5 MiB (1940 B/r) | – |
| sec_orders_by_user_id | 50,000 | 1 | async | 164,389 rows/s | 0.02s | 0.060 | 0.070 | 0.082 | 0.161 | 233 MiB | 92.5 MiB (1940 B/r) | ~10.0 rows/op |
| sec_users_by_region_limit100 | 5,000 | 1 | async | 289,261 rows/s | 0.10s | 0.341 | 0.379 | 0.442 | 0.600 | 233 MiB | 92.5 MiB (19401 B/r) | 10% selectivity, LIMIT 100 |
| sec_orders_by_status_limit100 | 50,000 | 1 | async | 387,601 rows/s | 0.08s | 0.256 | 0.276 | 0.300 | 0.363 | 233 MiB | 92.5 MiB (1940 B/r) | 20% selectivity, LIMIT 100 |
| sec_orders_status_full_scan | 50,000 | 1 | async | 489,592 rows/s | 0.02s | – | – | – | – | 235 MiB | 92.5 MiB (1940 B/r) | – |
| range_pk_100 | 50,000 | 1 | async | 952,297 rows/s | 0.03s | 0.103 | 0.115 | 0.123 | 0.229 | 235 MiB | 92.5 MiB (1940 B/r) | – |
| range_pk_1000 | 50,000 | 1 | async | 1,395,792 rows/s | 0.21s | 0.709 | 0.756 | 0.965 | 1.04 | 237 MiB | 92.5 MiB (1940 B/r) | – |
| range_reverse_desc_top50 | 50,000 | 1 | async | 832,033 rows/s | 0.02s | 0.055 | 0.069 | 0.076 | 0.232 | 237 MiB | 92.5 MiB (1940 B/r) | – |
| pagination_keyset_limit50 | 50,000 | 1 | async | 822,068 rows/s | 0.00s | 0.059 | 0.068 | 0.073 | 0.073 | 237 MiB | 92.5 MiB (1940 B/r) | cursor=49949 |
| pagination_offset_49950_limit50 | 50,000 | 1 | async | 2,669 rows/s | 1.41s | 18.59 | 19.21 | 19.80 | 19.80 | 248 MiB | 92.5 MiB (1940 B/r) | offset=49950 |
| join_2way_orders_users_region_limit100 | 50,000 | 1 | async | 295,478 rows/s | 0.03s | 0.331 | 0.378 | 0.411 | 0.411 | 247 MiB | 92.5 MiB (1940 B/r) | – |
| join_2way_full_group_by_region | 50,000 | 1 | async | 388,179 rows/s | 0.13s | – | – | – | – | 247 MiB | 92.5 MiB (1940 B/r) | – |
| join_3way_items_orders_products | 100,000 | 1 | async | 31,119 rows/s | 0.00s | 0.056 | 0.092 | 0.102 | 0.102 | 248 MiB | 92.5 MiB (970 B/r) | – |
| api_builder_select_user_orders | 50,000 | 1 | async | 165,249 rows/s | 0.01s | 0.061 | 0.069 | 0.076 | 0.080 | 248 MiB | 92.5 MiB (1940 B/r) | – |
| api_relational_findmany_with_users | 50,000 | 1 | async | 107,126 rows/s | 0.01s | 0.085 | 0.103 | 0.130 | 0.440 | 248 MiB | 92.5 MiB (1940 B/r) | – |
| api_tagged_sql_user_orders | 50,000 | 1 | async | 187,282 rows/s | 0.01s | 0.051 | 0.063 | 0.068 | 0.068 | 248 MiB | 92.5 MiB (1940 B/r) | – |
| api_raw_execute_user_orders | 50,000 | 1 | async | 194,349 rows/s | 0.01s | 0.048 | 0.061 | 0.066 | 0.069 | 248 MiB | 92.5 MiB (1940 B/r) | – |
| agg_full_summary_stats | 50,000 | 1 | async | 3,090,203 rows/s | 0.02s | – | – | – | – | 248 MiB | 92.5 MiB (1940 B/r) | – |
| agg_group_by_status | 50,000 | 1 | async | 2,868,905 rows/s | 0.02s | – | – | – | – | 248 MiB | 92.5 MiB (1940 B/r) | – |
| agg_group_by_user_having_gt_9 | 50,000 | 1 | async | 2,717,305 rows/s | 0.02s | – | – | – | – | 250 MiB | 92.5 MiB (1940 B/r) | – |
| agg_count_distinct_user_id | 50,000 | 1 | async | 3,013,569 rows/s | 0.02s | – | – | – | – | 250 MiB | 92.5 MiB (1940 B/r) | – |
| filter_json_get_users_country | 5,000 | 1 | async | 994,481 rows/s | 0.01s | – | – | – | – | 250 MiB | 92.5 MiB (19401 B/r) | – |
| filter_like_prefix_products_sku | 1,000 | 1 | async | 1,647,446 rows/s | 0.00s | – | – | – | – | 250 MiB | 92.5 MiB (97004 B/r) | – |

## Suite: `oltp` — Concurrent OLTP, YCSB Workloads, Contention, MVCC Lifecycle & HTTP

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| ycsb_a_50r_50u_zipf_w8 | 156,000 | 8 | async | 90,769 ops/s | 0.01s | 0.071 | 0.183 | 0.341 | 0.674 | 40 MiB | 88.9 MiB (598 B/r) | 29 conflicts; Zipfian theta=0.99 |
| ycsb_a_50r_50u_zipf_w32 | 156,000 | 32 | async | 114,534 ops/s | 0.01s | 0.211 | 0.686 | 1.14 | 1.87 | 40 MiB | 88.9 MiB (598 B/r) | 68 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w8 | 156,000 | 8 | async | 147,934 ops/s | 0.01s | 0.051 | 0.087 | 0.101 | 0.141 | 40 MiB | 88.9 MiB (598 B/r) | 1 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w32 | 156,000 | 32 | async | 202,936 ops/s | 0.00s | 0.123 | 0.386 | 0.482 | 0.613 | 40 MiB | 88.9 MiB (598 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w8 | 156,000 | 8 | async | 157,925 ops/s | 0.00s | 0.048 | 0.077 | 0.088 | 0.098 | 40 MiB | 88.9 MiB (598 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w32 | 156,000 | 32 | async | 218,346 ops/s | 0.00s | 0.112 | 0.343 | 0.521 | 0.595 | 40 MiB | 88.9 MiB (598 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_uniform_w8 | 156,000 | 8 | async | 156,997 ops/s | 0.00s | 0.050 | 0.078 | 0.087 | 0.096 | 40 MiB | 88.9 MiB (598 B/r) | Uniform |
| ycsb_c_100r_uniform_w32 | 156,000 | 32 | async | 188,636 ops/s | 0.00s | 0.143 | 0.344 | 0.456 | 0.580 | 40 MiB | 88.9 MiB (598 B/r) | Uniform |
| ycsb_d_read_latest_w8 | 156,000 | 8 | async | 117,359 ops/s | 0.00s | 0.064 | 0.103 | 0.130 | 0.154 | 40 MiB | 88.9 MiB (598 B/r) | 5% append / 95% read recent |
| ycsb_d_read_latest_w32 | 156,000 | 32 | async | 131,097 ops/s | 0.00s | 0.205 | 0.484 | 0.563 | 0.624 | 40 MiB | 88.9 MiB (598 B/r) | 5% append / 95% read recent |
| ycsb_f_order_placement_tx_w8 | 156,000 | 8 | async | 12,898 ops/s | 0.01s | 0.299 | 0.640 | 4.52 | 4.98 | 40 MiB | 88.9 MiB (598 B/r) | 17 conflicts; OCC retries=0 |
| disjoint_writes_async_w1 | 1,000 | 1 | async | 28,398 ops/s | 0.02s | 0.033 | 0.041 | 0.049 | 0.064 | 40 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w4 | 1,000 | 4 | async | 68,686 ops/s | 0.01s | 0.052 | 0.080 | 0.151 | 0.555 | 40 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w8 | 1,000 | 8 | async | 58,381 ops/s | 0.01s | 0.120 | 0.250 | 0.669 | 0.783 | 40 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w16 | 1,000 | 16 | async | 59,639 ops/s | 0.01s | 0.221 | 0.651 | 0.866 | 1.04 | 41 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w32 | 1,000 | 32 | async | 57,936 ops/s | 0.01s | 0.417 | 1.29 | 1.84 | 2.17 | 41 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_sync_w1 | 1,000 | 1 | sync | 249 ops/s | 4.02s | 4.00 | 4.17 | 5.04 | 10.05 | 41 MiB | 64.0 MiB (67109 B/r) | 1.0 c/fsync; group commit sync |
| disjoint_writes_sync_w8 | 1,000 | 8 | sync | 1,851 ops/s | 0.54s | 4.02 | 6.99 | 8.13 | 8.96 | 41 MiB | 64.0 MiB (67109 B/r) | 7.5 c/fsync; group commit sync |
| disjoint_writes_sync_w32 | 1,000 | 32 | sync | 2,390 ops/s | 0.42s | 12.02 | 26.15 | 35.85 | 47.97 | 41 MiB | 64.0 MiB (67109 B/r) | 9.9 c/fsync; group commit sync |
| disjoint_writes_sync_w64 | 1,024 | 64 | sync | 2,373 ops/s | 0.42s | 20.11 | 67.07 | 91.00 | 108.1 | 41 MiB | 64.0 MiB (65536 B/r) | 9.7 c/fsync; group commit sync |
| isolation_snapshot_w8 | 156,000 | 8 | async | 10,188 ops/s | 0.02s | 0.128 | 0.687 | 1.62 | 2.69 | 41 MiB | 88.9 MiB (598 B/r) | snapshot; 32 conflicts; isolation=snapshot |
| isolation_serializable_w8 | 156,000 | 8 | async | 30,201 ops/s | 0.01s | 0.141 | 0.232 | 0.340 | 1.63 | 42 MiB | 88.9 MiB (598 B/r) | serializable; 19 conflicts; isolation=serializable |
| hotkey_tx_rmw_w1 | 1 | 1 | async | 11,633 ops/s | 0.01s | 0.075 | 0.117 | 0.223 | 0.223 | 42 MiB | 64.0 MiB (67108864 B/r) | db.tx RMW with OCC retry |
| hotkey_tx_rmw_w8 | 1 | 8 | async | 2,706 ops/s | 0.04s | 0.120 | 12.78 | 23.78 | 23.78 | 42 MiB | 64.0 MiB (67108864 B/r) | 38 conflicts; db.tx RMW with OCC retry |
| hotkey_tx_rmw_w16 | 1 | 16 | async | 2,108 ops/s | 0.05s | 0.161 | 21.70 | 46.96 | 46.96 | 42 MiB | 64.0 MiB (67108864 B/r) | 101 conflicts; db.tx RMW with OCC retry |
| hotkey_atomic_inc_w1 | 1 | 1 | async | 10,634 ops/s | 0.01s | 0.084 | 0.126 | 0.158 | 0.158 | 42 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w8 | 1 | 8 | async | 33,424 ops/s | 0.00s | 0.215 | 0.435 | 0.673 | 0.673 | 42 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w16 | 1 | 16 | async | 32,519 ops/s | 0.00s | 0.384 | 0.825 | 1.10 | 1.10 | 42 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| mvcc_before_point_lookup | 156,000 | 1 | async | 38,625 ops/s | 0.01s | 0.024 | 0.035 | 0.048 | 0.083 | 42 MiB | 90.5 MiB | – |
| mvcc_before_range_scan_100 | 156,000 | 1 | async | 9,472 ops/s | 0.01s | 0.101 | 0.117 | 0.139 | 0.139 | – | – | – |
| mvcc_churn_under_snapshot | 156,000 | 1 | async | 109,230 rows/s | 0.18s | – | – | – | – | – | – | disk 94.9MB -> 94.9MB |
| mvcc_during_point_lookup | 156,000 | 1 | async | 34,885 ops/s | 0.01s | 0.026 | 0.040 | 0.056 | 0.084 | 47 MiB | 90.5 MiB | – |
| mvcc_during_range_scan_100 | 156,000 | 1 | async | 9,556 ops/s | 0.01s | 0.102 | 0.121 | 0.126 | 0.126 | – | – | – |
| mvcc_vacuum | 156,000 | 1 | async | 241,182 rows/s | 0.08s | – | – | – | – | 57 MiB | 90.5 MiB (609 B/r) | removed 20000 dead versions |
| mvcc_compact | 156,000 | 1 | async | 5 ops/s | 0.18s | – | – | – | – | 57 MiB | 113 MiB (761 B/r) | reclaimed 0.00 MB |
| mvcc_after_point_lookup | 156,000 | 1 | async | 39,179 ops/s | 0.01s | 0.024 | 0.031 | 0.050 | 0.054 | 58 MiB | 113 MiB | – |
| mvcc_after_range_scan_100 | 156,000 | 1 | async | 9,317 ops/s | 0.01s | 0.106 | 0.116 | 0.121 | 0.121 | – | – | – |
| transport_embedded_point_lookup_w1 | 156,000 | 1 | async | 37,679 ops/s | 0.00s | 0.024 | 0.036 | 0.052 | 0.052 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_embedded_point_lookup_w16 | 156,000 | 16 | async | 167,997 ops/s | 0.00s | 0.091 | 0.161 | 0.179 | 0.179 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_embedded_mixed_90_10_w1 | 156,000 | 1 | async | 29,343 ops/s | 0.00s | 0.028 | 0.047 | 0.068 | 0.068 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_embedded_mixed_90_10_w16 | 156,000 | 16 | async | 120,889 ops/s | 0.00s | 0.126 | 0.220 | 0.236 | 0.236 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_embedded_tx_w1 | 156,000 | 1 | async | 13,203 ops/s | 0.00s | 0.072 | 0.083 | 0.096 | 0.096 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_embedded_tx_w16 | 156,000 | 16 | async | 44,668 ops/s | 0.00s | 0.299 | 0.481 | 0.588 | 0.588 | 59 MiB | 88.9 MiB (598 B/r) | 1 conflicts |
| transport_http_point_lookup_w1 | 156,000 | 1 | async | 6,391 ops/s | 0.02s | 0.134 | 0.234 | 0.316 | 0.316 | 59 MiB | 88.9 MiB (598 B/r) | – |
| transport_http_point_lookup_w16 | 156,000 | 16 | async | 18,297 ops/s | 0.01s | 0.461 | 2.42 | 2.43 | 2.43 | 60 MiB | 88.9 MiB (598 B/r) | – |
| transport_http_mixed_90_10_w1 | 156,000 | 1 | async | 9,103 ops/s | 0.01s | 0.107 | 0.130 | 0.158 | 0.158 | 60 MiB | 88.9 MiB (598 B/r) | – |
| transport_http_mixed_90_10_w16 | 156,000 | 16 | async | 39,161 ops/s | 0.00s | 0.355 | 0.648 | 0.677 | 0.677 | 60 MiB | 88.9 MiB (598 B/r) | – |
| transport_http_tx_w1 | 156,000 | 1 | async | 3,195 ops/s | 0.02s | 0.285 | 0.393 | 0.464 | 0.464 | 60 MiB | 88.9 MiB (598 B/r) | – |
| transport_http_tx_w16 | 156,000 | 16 | async | 8,483 ops/s | 0.01s | 1.51 | 2.60 | 3.05 | 3.05 | 60 MiB | 88.9 MiB (598 B/r) | 1 conflicts |

---
_Generated by `tools/bench/large/run.ts` — reproduce with `bun tools/bench/large/run.ts --scale quick --durability async --suite ingest,queries,oltp`._
