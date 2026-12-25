# WaveDB Large-Scale Benchmark Report (`medium`)

## Environment & Run Metadata

| Property | Value |
|---|---|
| CPU | Apple M4 (10 cores) |
| Platform | `darwin-arm64` |
| Memory | 16 GiB |
| Runtime | Bun 1.5.1 |
| Git Commit | `89f5bfb` (dirty) |
| Timestamp | `2026-12-25T00:56:11.153Z` |
| Default Durability | `async` |
| Suites Run | `ingest`, `queries`, `oltp` |
| Total Wall Time | 132.51 s |

## Dataset Scale Summary

| Table / Parameter | Count |
|---|---:|
| Tier | `medium` |
| `users` | 25,000 |
| `products` | 5,000 |
| `orders` | 250,000 |
| `order_items` (2/order) | 500,000 |
| `events` | 100,000 |
| **Total 5-Table Rows** | **880,000** |
| Op Scale / Sync Ops | 1× / 3,000 |
| MVCC Churn | 3 rounds × 50,000 rows |

## Key Ratios & Highlights

- **Peak bulk ingest**: **103,522 rows/s** (batch_async_1000, 964 B/row on disk)
- **Index write amplification (0 → 5 indexes)**: **3.57×** slower ingest (372,082 → 104,154 rows/s, disk amp **3.59×**)
- **PK lookup Zipfian vs Uniform**: **1.07×** (190,265 vs 177,886 ops/s; p99 0.276 ms vs 0.277 ms)
- **Keyset vs Deep OFFSET pagination**: **319.5×** faster (16,613 vs 52 ops/s; p50 0.059 ms vs 18.83 ms)
- **Async disjoint write scaling**: **3.16×** from w=1 (29,543 ops/s) to w=4 (93,228 ops/s)
- **Sync group-commit scaling**: **9.4×** from w=1 (249 ops/s) to w=32 (2,332 ops/s, 10.0 commits/fsync)
- **Serializable vs Snapshot throughput**: **78.3%** (31,245 vs 39,898 ops/s; conflicts 125 vs 110)
- **Hot-key atomic `inc(1)` vs `db.tx` RMW (w=16)**: **6.2×** faster (34,749 vs 5,569 ops/s)
- **MVCC point-lookup p99 (before → during churn → after vacuum+compact)**: **0.047 ms → 0.058 ms → 0.050 ms**
- **HTTP (`serve()`+`connect()`) vs Embedded point lookup**: **38,096** vs **181,992 ops/s** (p50 0.353 ms vs 0.084 ms)

## Suite: `ingest` — Ingest, Index Amplification, Upserts, Backfill & Cold Reopen

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| batch_async_100 | 250,000 | 1 | async | 101,467 rows/s | 2.46s | – | – | – | – | 199 MiB | 230 MiB (965 B/r) | batchSize=100, 5-index orders |
| batch_async_1000 | 250,000 | 1 | async | 103,522 rows/s | 2.41s | – | – | – | – | 148 MiB | 230 MiB (964 B/r) | batchSize=1000, 5-index orders |
| batch_async_5000 | 250,000 | 1 | async | 102,510 rows/s | 2.44s | – | – | – | – | 117 MiB | 229 MiB (961 B/r) | batchSize=5000, 5-index orders |
| batch_sync_1000 | 250,000 | 1 | sync | 73,185 rows/s | 3.42s | – | – | – | – | 121 MiB | 230 MiB (964 B/r) | 1.0 c/fsync; batchSize=1000, durable sync |
| batch_sync_5000 | 250,000 | 1 | sync | 91,081 rows/s | 2.74s | – | – | – | – | 140 MiB | 229 MiB (961 B/r) | 1.0 c/fsync; batchSize=5000, durable sync |
| idx_amp_0idx | 250,000 | 1 | async | 372,082 rows/s | 0.67s | – | – | – | – | 147 MiB | 64.0 MiB (268 B/r) | PK only (0 secondary indexes) |
| idx_amp_1idx | 250,000 | 1 | async | 268,250 rows/s | 0.93s | – | – | – | – | 147 MiB | 95.6 MiB (401 B/r) | PK + 1 secondary index (user_id) |
| idx_amp_5idx | 250,000 | 1 | async | 104,154 rows/s | 2.40s | – | – | – | – | 152 MiB | 230 MiB (964 B/r) | PK + 2 secondary + 1 unique + 2 composite |
| wide_text_128B | 262,144 | 1 | async | 215,160 rows/s · 26.3 MB/s | 1.22s | – | – | – | – | 212 MiB | 109 MiB (435 B/r) | 32.0 MB total text payload |
| wide_blob_128B | 262,144 | 1 | async | 267,866 rows/s · 32.7 MB/s | 0.98s | – | – | – | – | 51 MiB | 109 MiB (435 B/r) | 32.0 MB total BLOB payload |
| wide_text_1KB | 32,768 | 1 | async | 157,643 rows/s · 153.9 MB/s | 0.21s | – | – | – | – | 92 MiB | 64.0 MiB (2048 B/r) | 32.0 MB total text payload |
| wide_blob_1KB | 32,768 | 1 | async | 202,915 rows/s · 198.2 MB/s | 0.16s | – | – | – | – | 97 MiB | 64.0 MiB (2048 B/r) | 32.0 MB total BLOB payload |
| wide_text_8KB | 4,096 | 1 | async | 77,115 rows/s · 602.5 MB/s | 0.05s | – | – | – | – | 144 MiB | 64.0 MiB (16386 B/r) | 32.0 MB total text payload |
| wide_blob_8KB | 4,096 | 1 | async | 49,943 rows/s · 390.2 MB/s | 0.08s | – | – | – | – | 155 MiB | 64.0 MiB (16386 B/r) | 32.0 MB total BLOB payload |
| wide_text_64KB | 512 | 1 | async | 17,076 rows/s · 1067.2 MB/s | 0.03s | – | – | – | – | 197 MiB | 64.0 MiB (131085 B/r) | 32.0 MB total text payload |
| wide_blob_64KB | 512 | 1 | async | 8,255 rows/s · 515.9 MB/s | 0.06s | – | – | – | – | 213 MiB | 64.0 MiB (131085 B/r) | 32.0 MB total BLOB payload |
| upsert_do_update_50_50 | 187,500 | 1 | async | 102,566 rows/s | 1.22s | – | – | – | – | 183 MiB | 230 MiB (1285 B/r) | 50% conflict / 50% new on base=125000 |
| upsert_do_nothing_50_50 | 187,500 | 1 | async | 147,925 rows/s | 0.85s | – | – | – | – | 191 MiB | 203 MiB (1137 B/r) | 50% conflict / 50% new on base=125000 |
| secondary_index_backfill | 250,000 | 1 | async | 1,112,560 rows/s | 0.22s | – | – | – | – | 263 MiB | 89.0 MiB (373 B/r) | EXPLAIN verified: SEARCH orders_0idx AS orders_0idx USING INDEX orders_0idx_user_id_idx (user_id=?) |
| cold_reopen | 880,000 | 1 | async | 0 ops/s | 3.54s | 3535.3 | 3535.3 | 3535.3 | 3535.3 | 462 MiB | 508 MiB (605 B/r) | – |
| cold_first_point_lookup | 880,000 | 1 | async | 391 ops/s | 0.00s | 2.56 | 2.56 | 2.56 | 2.56 | – | – | – |
| cold_first_range_scan_100 | 880,000 | 1 | async | 1,817 ops/s | 0.00s | 0.550 | 0.550 | 0.550 | 0.550 | – | – | – |

## Suite: `queries` — Indexed Queries, Pagination, JOINs, API Layers & Aggregations

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| seed_relational_db | 880,000 | 1 | async | 55,428 rows/s | 15.88s | – | – | – | – | 72 MiB | 513 MiB (612 B/r) | users=25000 orders=250000 items=500000 |
| explain_index_verification | 250,000 | 1 | async | 5,820 ops/s | 0.00s | – | – | – | – | 73 MiB | 513 MiB (2153 B/r) | 4/4 index plans verified |
| point_pk_uniform | 250,000 | 1 | async | 40,312 rows/s | 0.25s | 0.024 | 0.029 | 0.036 | 0.056 | 73 MiB | 513 MiB (2153 B/r) | – |
| point_unique_ref_uniform | 250,000 | 1 | async | 31,879 rows/s | 0.31s | 0.031 | 0.036 | 0.043 | 0.071 | 76 MiB | 513 MiB (2153 B/r) | – |
| point_composite_user_created_uniform | 250,000 | 1 | async | 30,414 rows/s | 0.33s | 0.032 | 0.038 | 0.044 | 0.111 | 78 MiB | 513 MiB (2153 B/r) | – |
| point_pk_uniform | 250,000 | 16 | async | 177,886 rows/s | 0.06s | 0.088 | 0.147 | 0.277 | 0.345 | 78 MiB | 513 MiB (2153 B/r) | – |
| point_unique_ref_uniform | 250,000 | 16 | async | 145,713 rows/s | 0.07s | 0.105 | 0.177 | 0.291 | 0.414 | 78 MiB | 513 MiB (2153 B/r) | – |
| point_composite_user_created_uniform | 250,000 | 16 | async | 139,909 rows/s | 0.07s | 0.108 | 0.182 | 0.340 | 0.548 | 79 MiB | 513 MiB (2153 B/r) | – |
| point_pk_zipf | 250,000 | 1 | async | 41,060 rows/s | 0.24s | 0.024 | 0.028 | 0.032 | 0.077 | 79 MiB | 513 MiB (2153 B/r) | – |
| point_unique_ref_zipf | 250,000 | 1 | async | 32,907 rows/s | 0.30s | 0.030 | 0.036 | 0.041 | 0.078 | 79 MiB | 513 MiB (2153 B/r) | – |
| point_composite_user_created_zipf | 250,000 | 1 | async | 31,961 rows/s | 0.31s | 0.031 | 0.036 | 0.041 | 0.136 | 80 MiB | 513 MiB (2153 B/r) | – |
| point_pk_zipf | 250,000 | 16 | async | 190,265 rows/s | 0.05s | 0.084 | 0.136 | 0.276 | 0.354 | 80 MiB | 513 MiB (2153 B/r) | – |
| point_unique_ref_zipf | 250,000 | 16 | async | 158,430 rows/s | 0.06s | 0.098 | 0.166 | 0.265 | 0.351 | 80 MiB | 513 MiB (2153 B/r) | – |
| point_composite_user_created_zipf | 250,000 | 16 | async | 153,141 rows/s | 0.07s | 0.101 | 0.169 | 0.259 | 0.425 | 80 MiB | 513 MiB (2153 B/r) | – |
| sec_orders_by_user_id | 250,000 | 1 | async | 147,816 rows/s | 0.14s | 0.067 | 0.078 | 0.087 | 0.250 | 80 MiB | 513 MiB (2153 B/r) | ~10.0 rows/op |
| sec_users_by_region_limit100 | 25,000 | 1 | async | 276,746 rows/s | 0.72s | 0.358 | 0.380 | 0.452 | 0.659 | 80 MiB | 513 MiB (21527 B/r) | 10% selectivity, LIMIT 100 |
| sec_orders_by_status_limit100 | 250,000 | 1 | async | 349,164 rows/s | 0.57s | 0.286 | 0.300 | 0.323 | 0.478 | 80 MiB | 513 MiB (2153 B/r) | 20% selectivity, LIMIT 100 |
| sec_orders_status_full_scan | 250,000 | 1 | async | 419,095 rows/s | 0.12s | – | – | – | – | 86 MiB | 513 MiB (2153 B/r) | – |
| range_pk_100 | 250,000 | 1 | async | 931,229 rows/s | 0.21s | 0.104 | 0.118 | 0.236 | 0.319 | 86 MiB | 513 MiB (2153 B/r) | – |
| range_pk_1000 | 250,000 | 1 | async | 1,314,062 rows/s | 1.52s | 0.743 | 0.955 | 1.08 | 1.37 | 86 MiB | 513 MiB (2153 B/r) | – |
| range_reverse_desc_top50 | 250,000 | 1 | async | 833,075 rows/s | 0.12s | 0.058 | 0.067 | 0.076 | 0.268 | 86 MiB | 513 MiB (2153 B/r) | – |
| pagination_keyset_limit50 | 250,000 | 1 | async | 830,645 rows/s | 0.03s | 0.059 | 0.068 | 0.077 | 0.216 | 86 MiB | 513 MiB (2153 B/r) | cursor=49999 |
| pagination_offset_50000_limit50 | 250,000 | 1 | async | 2,611 rows/s | 1.91s | 18.83 | 20.42 | 20.88 | 20.88 | 91 MiB | 513 MiB (2153 B/r) | offset=50000 |
| join_2way_orders_users_region_limit100 | 250,000 | 1 | async | 259,589 rows/s | 0.19s | 0.383 | 0.403 | 0.448 | 0.621 | 91 MiB | 513 MiB (2153 B/r) | – |
| join_2way_full_group_by_region | 250,000 | 1 | async | 358,713 rows/s | 0.70s | – | – | – | – | 91 MiB | 513 MiB (2153 B/r) | – |
| join_3way_items_orders_products | 500,000 | 1 | async | 31,286 rows/s | 0.03s | 0.062 | 0.077 | 0.088 | 0.107 | 91 MiB | 513 MiB (1076 B/r) | – |
| api_builder_select_user_orders | 250,000 | 1 | async | 145,108 rows/s | 0.07s | 0.068 | 0.078 | 0.085 | 0.181 | 91 MiB | 513 MiB (2153 B/r) | – |
| api_relational_findmany_with_users | 250,000 | 1 | async | 100,773 rows/s | 0.10s | 0.096 | 0.112 | 0.132 | 0.744 | 91 MiB | 513 MiB (2153 B/r) | – |
| api_tagged_sql_user_orders | 250,000 | 1 | async | 160,145 rows/s | 0.06s | 0.061 | 0.075 | 0.081 | 0.275 | 91 MiB | 513 MiB (2153 B/r) | – |
| api_raw_execute_user_orders | 250,000 | 1 | async | 162,833 rows/s | 0.06s | 0.060 | 0.073 | 0.082 | 0.147 | 91 MiB | 513 MiB (2153 B/r) | – |
| agg_full_summary_stats | 250,000 | 1 | async | 3,005,672 rows/s | 0.08s | – | – | – | – | 91 MiB | 513 MiB (2153 B/r) | – |
| agg_group_by_status | 250,000 | 1 | async | 2,715,821 rows/s | 0.09s | – | – | – | – | 91 MiB | 513 MiB (2153 B/r) | – |
| agg_group_by_user_having_gt_9 | 250,000 | 1 | async | 2,581,883 rows/s | 0.10s | – | – | – | – | 100 MiB | 513 MiB (2153 B/r) | – |
| agg_count_distinct_user_id | 250,000 | 1 | async | 2,694,516 rows/s | 0.09s | – | – | – | – | 100 MiB | 513 MiB (2153 B/r) | – |
| filter_json_get_users_country | 25,000 | 1 | async | 1,022,479 rows/s | 0.02s | – | – | – | – | 99 MiB | 513 MiB (21527 B/r) | – |
| filter_like_prefix_products_sku | 5,000 | 1 | async | 1,687,645 rows/s | 0.00s | – | – | – | – | 99 MiB | 513 MiB (107636 B/r) | – |

## Suite: `oltp` — Concurrent OLTP, YCSB Workloads, Contention, MVCC Lifecycle & HTTP

| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| ycsb_a_50r_50u_zipf_w8 | 780,000 | 8 | async | 109,835 ops/s | 0.05s | 0.062 | 0.132 | 0.240 | 0.508 | 114 MiB | 474 MiB (638 B/r) | 94 conflicts; Zipfian theta=0.99 |
| ycsb_a_50r_50u_zipf_w32 | 780,000 | 32 | async | 124,946 ops/s | 0.04s | 0.180 | 0.682 | 1.07 | 1.83 | 114 MiB | 474 MiB (638 B/r) | 237 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w8 | 780,000 | 8 | async | 146,138 ops/s | 0.03s | 0.051 | 0.087 | 0.133 | 0.360 | 114 MiB | 474 MiB (638 B/r) | 2 conflicts; Zipfian theta=0.99 |
| ycsb_b_95r_5u_zipf_w32 | 780,000 | 32 | async | 210,726 ops/s | 0.02s | 0.130 | 0.312 | 0.434 | 0.560 | 114 MiB | 474 MiB (638 B/r) | 2 conflicts; Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w8 | 780,000 | 8 | async | 152,418 ops/s | 0.03s | 0.049 | 0.081 | 0.108 | 0.382 | 114 MiB | 474 MiB (638 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_zipf_w32 | 780,000 | 32 | async | 222,753 ops/s | 0.02s | 0.122 | 0.302 | 0.405 | 0.479 | 114 MiB | 474 MiB (638 B/r) | Zipfian theta=0.99 |
| ycsb_c_100r_uniform_w8 | 780,000 | 8 | async | 159,426 ops/s | 0.03s | 0.047 | 0.075 | 0.114 | 0.347 | 114 MiB | 474 MiB (638 B/r) | Uniform |
| ycsb_c_100r_uniform_w32 | 780,000 | 32 | async | 227,637 ops/s | 0.02s | 0.116 | 0.300 | 0.420 | 0.526 | 114 MiB | 474 MiB (638 B/r) | Uniform |
| ycsb_d_read_latest_w8 | 780,000 | 8 | async | 118,286 ops/s | 0.03s | 0.063 | 0.106 | 0.169 | 0.355 | 114 MiB | 474 MiB (638 B/r) | 5% append / 95% read recent |
| ycsb_d_read_latest_w32 | 780,000 | 32 | async | 168,267 ops/s | 0.02s | 0.169 | 0.371 | 0.477 | 0.627 | 114 MiB | 474 MiB (638 B/r) | 5% append / 95% read recent |
| ycsb_f_order_placement_tx_w8 | 780,000 | 8 | async | 22,991 ops/s | 0.04s | 0.262 | 0.567 | 1.92 | 7.31 | 114 MiB | 474 MiB (638 B/r) | 87 conflicts; OCC retries=0 |
| disjoint_writes_async_w1 | 1,000 | 1 | async | 29,543 ops/s | 0.14s | 0.030 | 0.041 | 0.098 | 0.294 | 114 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w4 | 1,000 | 4 | async | 93,228 ops/s | 0.04s | 0.040 | 0.063 | 0.094 | 0.324 | 76 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w8 | 1,000 | 8 | async | 88,959 ops/s | 0.04s | 0.081 | 0.176 | 0.263 | 0.587 | 76 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w16 | 1,000 | 16 | async | 91,475 ops/s | 0.04s | 0.148 | 0.427 | 0.624 | 0.850 | 76 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_async_w32 | 1,000 | 32 | async | 91,028 ops/s | 0.04s | 0.268 | 0.924 | 1.39 | 1.93 | 76 MiB | 64.0 MiB (67109 B/r) | disjoint PK updates |
| disjoint_writes_sync_w1 | 1,000 | 1 | sync | 249 ops/s | 12.06s | 4.00 | 4.11 | 4.94 | 10.13 | 76 MiB | 64.0 MiB (67109 B/r) | 1.0 c/fsync; group commit sync |
| disjoint_writes_sync_w8 | 1,000 | 8 | sync | 1,802 ops/s | 1.66s | 4.02 | 7.95 | 8.07 | 10.11 | 48 MiB | 64.0 MiB (67109 B/r) | 7.5 c/fsync; group commit sync |
| disjoint_writes_sync_w32 | 1,000 | 32 | sync | 2,332 ops/s | 1.29s | 12.34 | 27.15 | 38.80 | 47.51 | 48 MiB | 64.0 MiB (67109 B/r) | 10.0 c/fsync; group commit sync |
| disjoint_writes_sync_w64 | 1,024 | 64 | sync | 2,309 ops/s | 1.30s | 21.26 | 68.15 | 104.1 | 146.9 | 48 MiB | 64.0 MiB (65536 B/r) | 9.9 c/fsync; group commit sync |
| isolation_snapshot_w8 | 180,000 | 8 | async | 39,898 ops/s | 0.04s | 0.123 | 0.259 | 1.45 | 6.73 | 36 MiB | 95.8 MiB (558 B/r) | snapshot; 110 conflicts; isolation=snapshot |
| isolation_serializable_w8 | 180,000 | 8 | async | 31,245 ops/s | 0.05s | 0.108 | 0.236 | 1.38 | 8.89 | 36 MiB | 96.3 MiB (561 B/r) | serializable; 125 conflicts; isolation=serializable |
| hotkey_tx_rmw_w1 | 1 | 1 | async | 15,912 ops/s | 0.03s | 0.059 | 0.080 | 0.096 | 0.152 | 36 MiB | 64.0 MiB (67108864 B/r) | db.tx RMW with OCC retry |
| hotkey_tx_rmw_w8 | 1 | 8 | async | 5,979 ops/s | 0.08s | 0.068 | 0.119 | 38.93 | 52.29 | 36 MiB | 64.0 MiB (67108864 B/r) | 81 conflicts; db.tx RMW with OCC retry |
| hotkey_tx_rmw_w16 | 1 | 16 | async | 5,569 ops/s | 0.09s | 0.081 | 0.535 | 59.44 | 78.64 | 36 MiB | 64.0 MiB (67108864 B/r) | 153 conflicts; db.tx RMW with OCC retry |
| hotkey_atomic_inc_w1 | 1 | 1 | async | 14,938 ops/s | 0.03s | 0.059 | 0.102 | 0.138 | 0.416 | 36 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w8 | 1 | 8 | async | 40,986 ops/s | 0.01s | 0.174 | 0.381 | 0.716 | 0.917 | 36 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| hotkey_atomic_inc_w16 | 1 | 16 | async | 34,749 ops/s | 0.01s | 0.332 | 1.11 | 1.77 | 2.28 | 36 MiB | 64.0 MiB (67108864 B/r) | atomic inc(1) on int |
| mvcc_before_point_lookup | 780,000 | 1 | async | 36,791 ops/s | 0.01s | 0.025 | 0.038 | 0.047 | 0.049 | 68 MiB | 481 MiB | – |
| mvcc_before_range_scan_100 | 780,000 | 1 | async | 8,959 ops/s | 0.01s | 0.104 | 0.138 | 0.165 | 0.165 | – | – | – |
| mvcc_churn_under_snapshot | 780,000 | 1 | async | 104,332 rows/s | 1.44s | – | – | – | – | – | – | disk 504.7MB -> 504.7MB |
| mvcc_during_point_lookup | 780,000 | 1 | async | 35,547 ops/s | 0.01s | 0.026 | 0.043 | 0.058 | 0.059 | 81 MiB | 481 MiB | – |
| mvcc_during_range_scan_100 | 780,000 | 1 | async | 8,938 ops/s | 0.01s | 0.108 | 0.133 | 0.139 | 0.139 | – | – | – |
| mvcc_vacuum | 780,000 | 1 | async | 311,101 rows/s | 0.48s | – | – | – | – | 86 MiB | 506 MiB (680 B/r) | removed 150000 dead versions |
| mvcc_compact | 780,000 | 1 | async | 1 ops/s | 0.68s | – | – | – | – | 88 MiB | 574 MiB (771 B/r) | reclaimed 0.00 MB |
| mvcc_after_point_lookup | 780,000 | 1 | async | 34,615 ops/s | 0.01s | 0.028 | 0.035 | 0.050 | 0.056 | 88 MiB | 574 MiB | – |
| mvcc_after_range_scan_100 | 780,000 | 1 | async | 8,867 ops/s | 0.01s | 0.111 | 0.137 | 0.149 | 0.149 | – | – | – |
| transport_embedded_point_lookup_w1 | 180,000 | 1 | async | 39,696 ops/s | 0.01s | 0.024 | 0.031 | 0.047 | 0.051 | 94 MiB | 95.3 MiB (555 B/r) | – |
| transport_embedded_point_lookup_w16 | 180,000 | 16 | async | 181,992 ops/s | 0.00s | 0.084 | 0.159 | 0.187 | 0.209 | 94 MiB | 95.3 MiB (555 B/r) | – |
| transport_embedded_mixed_90_10_w1 | 180,000 | 1 | async | 34,972 ops/s | 0.01s | 0.026 | 0.041 | 0.056 | 0.104 | 94 MiB | 95.3 MiB (555 B/r) | – |
| transport_embedded_mixed_90_10_w16 | 180,000 | 16 | async | 159,717 ops/s | 0.00s | 0.075 | 0.193 | 0.545 | 0.592 | 94 MiB | 95.3 MiB (555 B/r) | – |
| transport_embedded_tx_w1 | 180,000 | 1 | async | 13,742 ops/s | 0.01s | 0.070 | 0.082 | 0.096 | 0.106 | 94 MiB | 95.4 MiB (556 B/r) | – |
| transport_embedded_tx_w16 | 180,000 | 16 | async | 59,466 ops/s | 0.00s | 0.244 | 0.447 | 0.568 | 0.597 | 94 MiB | 95.4 MiB (556 B/r) | 2 conflicts |
| transport_http_point_lookup_w1 | 180,000 | 1 | async | 9,452 ops/s | 0.05s | 0.100 | 0.182 | 0.263 | 0.875 | 95 MiB | 95.4 MiB (556 B/r) | – |
| transport_http_point_lookup_w16 | 180,000 | 16 | async | 38,096 ops/s | 0.01s | 0.353 | 0.870 | 0.934 | 1.31 | 95 MiB | 95.4 MiB (556 B/r) | – |
| transport_http_mixed_90_10_w1 | 180,000 | 1 | async | 14,089 ops/s | 0.04s | 0.067 | 0.088 | 0.105 | 0.166 | 95 MiB | 95.5 MiB (556 B/r) | – |
| transport_http_mixed_90_10_w16 | 180,000 | 16 | async | 46,168 ops/s | 0.01s | 0.306 | 0.613 | 0.765 | 1.06 | 95 MiB | 95.5 MiB (556 B/r) | – |
| transport_http_tx_w1 | 180,000 | 1 | async | 4,207 ops/s | 0.05s | 0.231 | 0.296 | 0.522 | 0.691 | 95 MiB | 95.5 MiB (557 B/r) | – |
| transport_http_tx_w16 | 180,000 | 16 | async | 11,163 ops/s | 0.02s | 1.28 | 2.02 | 2.38 | 2.42 | 95 MiB | 95.6 MiB (557 B/r) | 1 conflicts |

---
_Generated by `tools/bench/large/run.ts` — reproduce with `bun tools/bench/large/run.ts --scale medium --durability async --suite ingest,queries,oltp`._
