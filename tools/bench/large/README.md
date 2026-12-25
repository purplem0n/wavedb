# WaveDB Large-Scale Benchmark Suite

Comprehensive end-to-end performance, scalability, durability, and lifecycle benchmarks for WaveDB across both the public TypeScript API (via N-API) and the standalone Rust `wave-core` engine.

## Quick Start

```bash
# Fast sanity pass (~181k relational rows across 5 tables)
bun run bench:large:quick

# Default large-scale pass (~880k relational rows across 5 tables)
bun run bench:large

# Extra-large stress pass (~3.62M relational rows across 5 tables)
bun run bench:large:xl

# Standalone Rust wave-core benchmark (zero N-API/JS overhead)
bun run bench:rust
```

## CLI Options

### TypeScript Runner (`tools/bench/large/run.ts`)

```bash
bun tools/bench/large/run.ts \
  [--scale quick|medium|large] \
  [--rows <N>] \
  [--suite all|ingest,queries,oltp] \
  [--durability async|sync] \
  [--out <dir>] \
  [--keep-db]
```

| Flag | Default | Description |
|---|---|---|
| `--scale` | `medium` | Dataset & workload preset (`quick`, `medium`, `large`) |
| `--rows <N>` | *(tier default)* | Override `orders` count and proportionally scale `users`, `products`, `events`, and `churnSlice` |
| `--suite` | `all` | Run `all` or a comma-separated subset of `ingest,queries,oltp` |
| `--durability` | `async` | Default durability mode (`async` or `sync`) |
| `--out <dir>` | `tools/bench/large` | Output directory for `results.<tier>.json` and `report.<tier>.md` |
| `--keep-db` | `false` | Retain temporary database directories after run (otherwise cleaned up on exit/SIGINT/error) |

### Rust Engine Runner (`crates/wave-core/benches/large_bench.rs`)

```bash
cargo bench --bench large_bench -- --scale quick|medium|large [--json <path>]
```

## Dataset Scale Tiers

All relational suites operate on a shared 5-table schema (`users`, `products`, `orders`, `order_items`, `events`) plus a dedicated `blob_items` table for binary/wide-payload tests:

| Tier | `users` | `products` | `orders` | `order_items` | `events` | Total 5-Table Rows | `opsScale` | `syncOps` | Churn |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `quick` | 5,000 | 1,000 | 50,000 | 100,000 | 25,000 | **181,000** | 0.15× | 1,000 | 2 × 10k |
| `medium` | 25,000 | 5,000 | 250,000 | 500,000 | 100,000 | **880,000** | 1.0× | 3,000 | 3 × 50k |
| `large` | 100,000 | 20,000 | 1,000,000 | 2,000,000 | 500,000 | **3,620,000** | 2.0× | 5,000 | 3 × 200k |

## Suites Overview

1. **`ingest` (`suites/ingest.ts`)**
   - Batch-size scaling (100 / 1,000 / 5,000 rows/tx) under `async` and `sync` durability
   - Secondary & composite index write-amplification (0 vs 1 vs 5 indexes)
   - Wide text & BLOB payloads (128 B, 1 KB, 8 KB, 64 KB)
   - Batched `ON CONFLICT DO UPDATE` / `DO NOTHING` upserts (50% new / 50% conflicting)
   - Online `CREATE INDEX` backfill on a populated large table + `EXPLAIN` verification
   - Cold reopen + cold first point-lookup & range-scan latency
2. **`queries` (`suites/queries.ts`)**
   - Point lookups (PK, UNIQUE `ref`, composite `(user_id, created_at)`) under Uniform vs Zipfian (`theta=0.99`)
   - Secondary-index selectivity sweeps & `EXPLAIN` index-usage assertions
   - Range scans, reverse `DESC` top-K, Keyset pagination vs Deep `OFFSET` pagination
   - 2-way and 3-way `INNER JOIN`s with exactness assertions
   - API layer comparison (`db.select()`, `db.query.*.findMany()`, tagged `db.sql`, raw `db.execute()`)
   - Full-dataset analytical aggregations (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `GROUP BY`, `HAVING`, `COUNT(DISTINCT)`) and JSON/prefix `LIKE` filters
3. **`oltp` (`suites/oltp.ts`)**
   - YCSB-style mixed workloads (A, B, C, D, F transactional multi-table order placement with conservation assertions)
   - Concurrent disjoint writes scaling across workers (`async` & `sync` group commit `commits/fsync`)
   - Isolation level overhead (`snapshot` vs `serializable`)
   - Hot-key contention (`db.tx` RMW vs atomic `inc(1)`)
   - MVCC churn under a long-lived snapshot, followed by `vacuum()`, `compact()`, and before/during/after latency & disk telemetry
   - Embedded vs HTTP multi-process (`serve()` + `connect()`) comparison
4. **Rust `wave-core` (`crates/wave-core/benches/large_bench.rs`)**
   - Direct `wave-core` bulk inserts, multi-threaded concurrent writes (`async` & `sync`), Uniform/Zipfian point lookups, secondary-index lookups, range scans, `GROUP BY` aggregates, and MVCC churn/vacuum/compact — isolating engine performance from N-API/JS serialization overhead.

## Architecture & Methodology

- `types.ts` — Scale presets, telemetry interfaces (`LatencyStats`, `ResourceStats`, `EngineDelta`, `BenchEntry`), and `BenchContext`.
- `schema.ts` — Shared 5-table relational + `blob_items` schema with PK, UNIQUE, single-column, and composite indexes.
- `datagen.ts` — Deterministic Mulberry32 PRNG, O(1)-memory Gray et al. (1994) Zipfian sampler (`theta=0.99`), payload generators, and bounded-memory relational seeder.
- `harness.ts` — `openBenchDb()` (defaults `queryLog: false` so Studio logging never distorts measurements), recursive directory sizing, RSS peak sampling, bounded-memory latency percentile computation, and `runConcurrent()` / `runTimedPhase()`.
- `report.ts` — Captures CPU/RAM/runtime/git SHA and renders structured JSON + Markdown reports with key ratios.
- `run.ts` — CLI entry point, suite orchestration, signal-safe temp directory cleanup, and report generation.
