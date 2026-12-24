# WaveDB Multi-Model Audit Summary

## Metadata

- **Date:** 2026-12-24
- **Mode:** `/opc` `swarm-multi` (read-only workers, full-repository audit)
- **Requested models:** up to 15
- **Budget-clamped models:** 12 (`opencode-go` chat models within Price Contract)
- **Completed:** 12 / 12
- **Failed:** 0 / 12
- **Still running:** 0 / 12

### Completed Agents (12/12)

| Worker | Model | Session ID |
| --- | --- | --- |
| 1/12 | `opencode-go/beam-contributor` | `ses_d57a9adaeffeujMXRcbuS9J8QK` |
| 2/12 | `opencode-go/iceman-contributor-free` | `ses_d57a9adaaffc7etTW2VTnaXax4` |
| 3/12 | `opencode-go/hy4-flash` | `ses_d57a9adafffelz0Tjr542RckbZ` |
| 4/12 | `opencode-go/muse-ember-1.1` | `ses_d57a9adaaffdsLbtMavHUuUzmv` |
| 5/12 | `opencode-go/claude-haiku-5-5#medium` | `ses_d57a9ada8ffegeF6vS6RuevXCw` |
| 6/12 | `opencode-go/gpt-6-luna` | `ses_d57a9adaeffdvV9xtefKNvwPmg` |
| 7/12 | `opencode-go/subq-savant-1.4#high` | `ses_d57a9ada8ffdULLjG0BB0hn6lD` |
| 8/12 | `opencode-go/subq-savant-1.5#high` | `ses_d57a9adaaffe8Fwg6N4xtf7jjN` |
| 9/12 | `opencode-go/mimo-v2.6-flash` | `ses_d57a9adb4ffeuWaHhNLpPC7dhd` |
| 10/12 | `opencode-go/qwen3.8-flash` | `ses_d57a9ada8ffcwtFtZFxaLaMr0z` |
| 11/12 | `opencode-go/glm-5.3-flash` | `ses_d57a9ada7ffeOBwWxYu6Ot1sbs` |
| 12/12 | `opencode-go/deepseek-v4.1-flash` | `ses_d57a9ada5ffez1A2qrlizR1jDI` |

---

## Summary Table (Consensus Issues, `$N >= 2`)

| Issue | Severity | Category | Consensus |
| --- | --- | --- | --- |
| FK parent-delete/update enforcement scans full child tables per row (10) | High | Perf / CPU | 10/12 |
| Global login/setup rate-limit bucket enables trivial admin lockout (9) | Medium | Bug / DoS | 9/12 |
| Malformed percent-encoding in static-asset URL crashes Node server (8) | Critical / High | Bug / DoS | 8/12 |
| Table rebuild materializes full table and issues per-row INSERTs (8) | Medium | Perf / Memory | 8/12 |
| Read-only commits, rollbacks, and conflicts write metadata under global commit lock (8) | High | Perf / CPU | 8/12 |
| Foreign keys referencing a non-PK UNIQUE column always fail at runtime (7) | High | Bug | 7/12 |
| Commutative `UPDATE ... SET col = col + N` breaks read-your-own-write and FK checks (6) | Critical / High | Bug | 6/12 |
| Per-row catalog JSON reads/deserialization on DML hot path (6) | Medium | Perf / CPU | 6/12 |
| `ALTER TABLE ADD COLUMN` drops `REFERENCES` or skips `UNIQUE` backfill (5) | High | Bug | 5/12 |
| `TableDef::decode_value` clones values / is O(columns²) per row (5) | Medium | Perf / Memory | 5/12 |
| Malformed percent-encoding in `Cookie` header causes 500 responses (4) | Low | Bug | 4/12 |
| `QueryLog` runs synchronous flush/compaction/full-file reads on hot path (4) | Medium | Perf / CPU | 4/12 |
| DDL operations (`create_index`, `delete_prefix`, export) materialize entire tables/indexes (4) | Low / Medium | Memory | 4/12 |
| Commutative `inc()` delta path never merges concurrent deltas and spuriously conflicts (3) | High | Bug / Perf | 3/12 |
| MVCC lost-update race between `begin()`, `visible_ts`, and `last_write` pruning (3) | High | Bug | 3/12 |
| `DbTxn::execute_sql` silently ignores `BEGIN`/`COMMIT`/`ROLLBACK` in scripts (3) | High | Bug | 3/12 |
| Leader lease acquisition is a non-atomic read-then-write CAS (split-brain risk) (3) | High / Medium | Bug | 3/12 |
| `rebuildTable` corrupts type changes / inserts `NULL` for new columns (3) | High / Medium | Bug | 3/12 |
| Unbounded `QueryLog` pending buffer when disk writes fail persistently (3) | Medium | Memory | 3/12 |
| `rebuildTable` fails to drop tables with inbound/self-referential foreign keys (3) | Medium | Bug | 3/12 |
| Silent integer wraparound/overflow in timestamp parsing and numeric casts (3) | Medium / Low | Bug | 3/12 |
| `Database.migrate()` reports duplicate/incorrect applied IDs on retry (3) | Low | Bug | 3/12 |
| Unbounded recursion over SQL expression trees overflows the stack (2) | Critical | Bug / DoS | 2/12 |
| Silent lost update when deferred commutative update precedes normal update in same tx (2) | Critical / High | Bug | 2/12 |
| Server buffers up to 64 MB request bodies before authentication (2) | High / Medium | Memory / DoS | 2/12 |
| Failed statement inside explicit transaction leaves partial writes / poisons tx (2) | High | Bug | 2/12 |
| Commutative delta path corrupts `NULL` / `REAL` / `BOOL` values (2) | High / Medium | Bug | 2/12 |
| Equijoins without a supporting index rescan the right table per left row (2) | Medium | Perf / CPU | 2/12 |
| `Scan::next` clones base keys on every merged row (2) | Medium | Perf / Memory | 2/12 |
| `IN (...)` and `IN (SELECT ...)` evaluate by linear scan per row (2) | Medium | Perf / CPU | 2/12 |
| Renaming a table silently breaks views that reference it (2) | Medium / Low | Bug | 2/12 |
| `LIKE ... ESCAPE` is ignored (Studio "contains" filter returns wrong rows) (2) | Medium | Bug | 2/12 |
| `LIKE` matching allocates per input character per row (2) | Low | Perf / Memory | 2/12 |
| `substr` start computation overflows on `i64::MIN` (2) | Low | Bug | 2/12 |
| CLI cached session token shadows an explicit `--password` (2) | Low | Bug | 2/12 |

---

## Consensus Findings (Sorted by `$N` Descending, Then Severity)

### FK parent-delete/update enforcement scans full child tables per row (10)

- **Severity:** High
- **Location:** `crates/wave-core/src/exec.rs:1009-1033` (`check_referencing_children`), `exec.rs:1897-1900`, `exec.rs:1929-1946`
- **Reported by:** `hy4-flash`, `muse-ember-1.1`, `gpt-6-luna`, `subq-savant-1.4#high`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `iceman-contributor-free`, `subq-savant-1.5#high`, `qwen3.8-flash`, `mimo-v2.6-flash`
- **Impact:** Deleting or updating `P` parent rows scans every row of every referencing child table (`C`) per parent row, giving O(P × C) DML and full child-table materialization.
- **Suggested fix:** Use a supporting index on child FK columns for point lookups (or auto-create one), and early-exit on the first matching child row.

### Global login/setup rate-limit bucket enables trivial admin lockout (9)

- **Severity:** Medium
- **Location:** `packages/wavedb/src/auth.ts:192-205` (`checkRateLimit`), `auth.ts:253-275` (`setup`, `login`)
- **Reported by:** `hy4-flash`, `muse-ember-1.1`, `claude-haiku-5-5#medium`, `gpt-6-luna`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `qwen3.8-flash`, `mimo-v2.6-flash`
- **Impact:** Rate limiting is keyed on constant global strings (`"login"`, `"setup"`), allowing any unauthenticated client to lock out all admin logins.
- **Suggested fix:** Key rate-limit buckets by client IP with bounded size and TTL eviction.

### Malformed percent-encoding in static-asset URL crashes Node server (8)

- **Severity:** Critical / High
- **Location:** `packages/wavedb/src/server.ts:420-455` (`serveStaticFile`), `server.ts:519-571` (`nodeListener`)
- **Reported by:** `claude-haiku-5-5#medium`, `gpt-6-luna`, `subq-savant-1.4#high`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `qwen3.8-flash`, `mimo-v2.6-flash`
- **Impact:** Malformed percent-encoding on static routes throws `URIError` from `decodeURIComponent` outside error handling, crashing the process or hanging the request.
- **Suggested fix:** Wrap `decodeURIComponent` in `try/catch` and return HTTP `400 Bad Request`.

### Foreign keys referencing a non-PK UNIQUE column always fail at runtime (7)

- **Severity:** High
- **Location:** `crates/wave-core/src/catalog.rs:372-380`, `catalog.rs:393-414`, `catalog.rs:489-529`
- **Reported by:** `hy4-flash`, `gpt-6-luna`, `subq-savant-1.4#high`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `iceman-contributor-free`, `subq-savant-1.5#high`
- **Impact:** DDL accepts FKs referencing secondary `UNIQUE` columns, but runtime validation only checks the primary key, causing valid child writes to fail.
- **Suggested fix:** Probe the matching unique secondary index key when `ref_columns` is not the primary key.

### Table rebuild materializes full table and issues per-row INSERTs (8)

- **Severity:** Medium
- **Location:** `packages/wavedb/src/rebuild.ts:36-70` (`copyRows`, `rebuildTable`)
- **Reported by:** `muse-ember-1.1`, `gpt-6-luna`, `subq-savant-1.4#high`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `qwen3.8-flash`, `mimo-v2.6-flash`
- **Impact:** Rebuilds load the entire table into JS memory and copy rows back with one sequential `INSERT` round-trip per row.
- **Suggested fix:** Stream/paginate rows and batch multi-row inserts (or rebuild natively inside `wave-core`).

### Read-only commits, rollbacks, and conflicts write metadata under global commit lock (8)

- **Severity:** High
- **Location:** `crates/wave-core/src/kv.rs:283-315` (`persist_cumulative_stats`), `kv.rs:928-962` (`Txn::commit`)
- **Reported by:** `muse-ember-1.1`, `claude-haiku-5-5#medium`, `gpt-6-luna`, `glm-5.3-flash`, `beam-contributor`, `iceman-contributor-free`, `qwen3.8-flash`, `mimo-v2.6-flash`
- **Impact:** Every read-only commit, rollback, and conflict acquires the global commit mutex and writes an LSM batch/journal entry just to persist counters.
- **Suggested fix:** Track read-only/rollback/conflict counters in memory with atomics and flush periodically or only on real write commits.

### `ALTER TABLE ADD COLUMN` drops `REFERENCES` or skips `UNIQUE` backfill (5)

- **Severity:** High
- **Location:** `crates/wave-core/src/catalog.rs:964-995` (`alter_table`, `AlterAction::AddColumn`)
- **Reported by:** `hy4-flash`, `gpt-6-luna`, `subq-savant-1.4#high`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`
- **Impact:** `REFERENCES` is silently dropped on `ADD COLUMN`, and `UNIQUE` index metadata is added without backfilling or validating existing rows.
- **Suggested fix:** Persist and validate `REFERENCES` metadata and backfill/verify `UNIQUE` indexes during `AddColumn`.

### Commutative `UPDATE ... SET col = col + N` breaks read-your-own-write and FK checks (6)

- **Severity:** Critical / High
- **Location:** `crates/wave-core/src/exec.rs:2089-2117`, `exec.rs:1085-1113`
- **Reported by:** `hy4-flash`, `subq-savant-1.4#high`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `iceman-contributor-free`, `mimo-v2.6-flash`
- **Impact:** Deferring delta updates to pre-commit breaks read-your-own-write inside a transaction, clobbers later writes/deletes on the same row, and bypasses FK `RESTRICT` checks.
- **Suggested fix:** Apply deltas consistently to transaction-local state or disable deferral when the row is later read, modified, deleted, or FK-constrained.

### Per-row catalog JSON reads/deserialization on DML hot path (6)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/catalog.rs` (catalog lookups inside DML loops)
- **Reported by:** `hy4-flash`, `glm-5.3-flash`, `deepseek-v4.1-flash`, `iceman-contributor-free`, `subq-savant-1.5#high`, `mimo-v2.6-flash`
- **Impact:** Hot-path DML repeatedly reads and deserializes catalog JSON definitions per row.
- **Suggested fix:** Cache resolved `TableDef` metadata once per statement or transaction.

### `TableDef::decode_value` clones values / is O(columns²) per row (5)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/catalog.rs:179-197` (`TableDef::decode_value`)
- **Reported by:** `muse-ember-1.1`, `subq-savant-1.4#high`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `qwen3.8-flash`
- **Impact:** Row decoding performs quadratic column lookups and extra value clones on the hottest read path.
- **Suggested fix:** Pre-build a column-index map or decode sequentially without secondary clones.

### Malformed percent-encoding in `Cookie` header causes 500 responses (4)

- **Severity:** Low
- **Location:** `packages/wavedb/src/auth.ts:179-190` (`parseCookies`)
- **Reported by:** `muse-ember-1.1`, `claude-haiku-5-5#medium`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`
- **Impact:** Malformed percent-escapes in `Cookie` headers throw `URIError` and return HTTP `500` instead of unauthenticated handling.
- **Suggested fix:** Wrap cookie decoding in `try/catch` and skip malformed entries.

### Commutative `inc()` delta path never merges concurrent deltas and spuriously conflicts (3)

- **Severity:** High
- **Location:** `crates/wave-core/src/exec.rs:21-22`, `exec.rs:1085-1113`
- **Reported by:** `muse-ember-1.1`, `claude-haiku-5-5#medium`, `glm-5.3-flash`
- **Impact:** Pre-commit whole-row equality check causes concurrent increments to abort and retry instead of merging deltas.

### MVCC lost-update race between `begin()`, `visible_ts`, and `last_write` pruning (3)

- **Severity:** High
- **Location:** `crates/wave-core/src/kv.rs:317-335`, `kv.rs:1036-1054`
- **Reported by:** `hy4-flash`, `claude-haiku-5-5#medium`, `deepseek-v4.1-flash`
- **Impact:** A concurrent `begin()` can observe a snapshot older than a commit whose `last_write` entry was already pruned, allowing lost updates.

### `DbTxn::execute_sql` silently ignores `BEGIN`/`COMMIT`/`ROLLBACK` in scripts (3)

- **Severity:** High
- **Location:** `crates/wave-core/src/db.rs:173-188` (`DbTxn::execute_sql`)
- **Reported by:** `hy4-flash`, `subq-savant-1.4#high`, `deepseek-v4.1-flash`
- **Impact:** `ROLLBACK` / `COMMIT` inside a script executed on an open transaction is silently ignored.

### Leader lease acquisition is a non-atomic read-then-write CAS (split-brain risk) (3)

- **Severity:** High / Medium
- **Location:** `packages/wavedb/src/leader.ts:89-129` (`writeLeaseCas`, `acquireLeaderLease`)
- **Reported by:** `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `qwen3.8-flash`
- **Impact:** Concurrent processes can both pass the read check and acquire leadership simultaneously.

### `rebuildTable` corrupts type changes / inserts `NULL` for new columns (3)

- **Severity:** High / Medium
- **Location:** `packages/wavedb/src/rebuild.ts:10-21`, `rebuild.ts:42-57`
- **Reported by:** `claude-haiku-5-5#medium`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`
- **Impact:** Type coercion and JSON-escaped values (wide ints/blobs) can be corrupted, and newly added columns receive explicit `NULL` instead of defaults.

### `QueryLog` runs synchronous flush/compaction/full-file reads on hot path (4)

- **Severity:** Medium
- **Location:** `packages/wavedb/src/queryLog.ts:335-339`, `queryLog.ts:426-477`
- **Reported by:** `hy4-flash`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`, `mimo-v2.6-flash`

### Unbounded `QueryLog` pending buffer when disk writes fail persistently (3)

- **Severity:** Medium
- **Location:** `packages/wavedb/src/queryLog.ts:439-446`, `queryLog.ts:514-522`
- **Reported by:** `claude-haiku-5-5#medium`, `deepseek-v4.1-flash`, `subq-savant-1.5#high`

### `rebuildTable` fails to drop tables with inbound/self-referential foreign keys (3)

- **Severity:** Medium
- **Location:** `packages/wavedb/src/rebuild.ts:61-70`, `crates/wave-core/src/catalog.rs:926-937`
- **Reported by:** `gpt-6-luna`, `deepseek-v4.1-flash`, `qwen3.8-flash`

### `Database.migrate()` reports duplicate/incorrect applied IDs on retry (3)

- **Severity:** Low
- **Location:** `packages/wavedb/src/db.ts:473-495`, `db.ts:541-564`
- **Reported by:** `hy4-flash`, `deepseek-v4.1-flash`, `qwen3.8-flash`

### DDL operations (`create_index`, `delete_prefix`, export) materialize entire tables/indexes (4)

- **Severity:** Low / Medium
- **Location:** `crates/wave-core/src/catalog.rs:839-868`
- **Reported by:** `hy4-flash`, `glm-5.3-flash`, `subq-savant-1.5#high`, `mimo-v2.6-flash`

### Unbounded recursion over SQL expression trees overflows the stack (2)

- **Severity:** Critical
- **Location:** `crates/wave-core/src/sql.rs:668,686-707`, `crates/wave-core/src/expr.rs:524,541`
- **Reported by:** `muse-ember-1.1`, `qwen3.8-flash`

### Server buffers up to 64 MB request bodies before authentication (2)

- **Severity:** High / Medium
- **Location:** `packages/wavedb/src/server.ts:93-128`, `server.ts:484,534`
- **Reported by:** `muse-ember-1.1`, `qwen3.8-flash`

### Failed statement inside explicit transaction leaves partial writes / poisons tx (2)

- **Severity:** High
- **Location:** `crates/wave-core/src/exec.rs`
- **Reported by:** `iceman-contributor-free`, `subq-savant-1.5#high`

### Commutative delta path corrupts `NULL` / `REAL` / `BOOL` values (2)

- **Severity:** High / Medium
- **Location:** `crates/wave-core/src/exec.rs`
- **Reported by:** `glm-5.3-flash`, `subq-savant-1.5#high`

### Equijoins without a supporting index rescan the right table per left row (2)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/exec.rs:1638-1657`
- **Reported by:** `muse-ember-1.1`, `qwen3.8-flash`

### Silent integer wraparound/overflow in timestamp parsing and numeric casts (3)

- **Severity:** Medium / Low
- **Location:** `crates/wave-core/src/value.rs:234-290`
- **Reported by:** `muse-ember-1.1`, `qwen3.8-flash`, `mimo-v2.6-flash`

### `Scan::next` clones base keys on every merged row (2)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/kv.rs:754-804`
- **Reported by:** `glm-5.3-flash`, `deepseek-v4.1-flash`

### `IN (...)` and `IN (SELECT ...)` evaluate by linear scan per row (2)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/expr.rs:758-777`, `expr.rs:842-861`
- **Reported by:** `muse-ember-1.1`, `deepseek-v4.1-flash`

### `LIKE` matching allocates per input character per row (2)

- **Severity:** Low
- **Location:** `crates/wave-core/src/expr.rs:789-803`, `expr.rs:936-971`
- **Reported by:** `claude-haiku-5-5#medium`, `deepseek-v4.1-flash`

### CLI cached session token shadows an explicit `--password` (2)

- **Severity:** Low
- **Location:** `packages/wave-cli/src/cli.ts:261-281`
- **Reported by:** `hy4-flash`, `subq-savant-1.5#high`

### Silent lost update when deferred commutative update precedes normal update in same tx (2)

- **Severity:** Critical / High
- **Location:** `crates/wave-core/src/exec.rs:1085-1113` (`DbTxn::commit`)
- **Reported by:** `glm-5.3-flash`, `mimo-v2.6-flash`

### Renaming a table silently breaks views that reference it (2)

- **Severity:** Medium / Low
- **Location:** `crates/wave-core/src/catalog.rs`
- **Reported by:** `subq-savant-1.4#high`, `mimo-v2.6-flash`

### `LIKE ... ESCAPE` is ignored (Studio "contains" filter returns wrong rows) (2)

- **Severity:** Medium
- **Location:** `crates/wave-core/src/expr.rs:789-803`
- **Reported by:** `subq-savant-1.5#high`, `mimo-v2.6-flash`

### `substr` start computation overflows on `i64::MIN` (2)

- **Severity:** Low
- **Location:** `crates/wave-core/src/expr.rs`
- **Reported by:** `claude-haiku-5-5#medium`, `mimo-v2.6-flash`

---

## Single-Agent Findings (`$N = 1`)

- **Medium:** `wave serve --leader --standby` cannot enter standby while a leader is alive (1) — `mimo-v2.6-flash`
- **Low:** N+1 queries for relation loading with a per-parent limit (1) — `mimo-v2.6-flash`

- **High:** `serve()` disables authentication by default for `wave()`-opened databases (1) — `hy4-flash` (`packages/wavedb/src/server.ts:596-599`)
- **High:** `int` columns typed as `number` but runtime decodes out-of-safe-range integers as `bigint` (1) — `beam-contributor`
- **Medium:** Query-log tail reads use repeated `Buffer.concat` (O(n²) copying) (1) — `beam-contributor`
- **Medium:** Process-global engine registry retains stale entries indefinitely (1) — `beam-contributor`
- **Medium:** Fsync failure returns an error after transaction is already published/committed (1) — `deepseek-v4.1-flash` (`crates/wave-core/src/kv.rs:940-945`)
- **Medium:** Schema push creates tables in declaration order without FK topological sort (1) — `deepseek-v4.1-flash` (`packages/wavedb/src/migrate.ts:139-153`)
- **Medium:** Studio SQL syntax highlighter is O(n²) on every keystroke (1) — `hy4-flash` (`packages/wave-studio/src/sqlHighlight.ts:54-97`)
- **Medium:** `ORDER BY` on a window function is silently ignored (1) — `glm-5.3-flash`
- **Medium:** `=` / `!=` with incomparable types both return `false` (1) — `glm-5.3-flash` (`crates/wave-core/src/expr.rs:872-884`)
- **Medium:** Mixed `Int`/`Real` comparison is lossy and non-transitive (1) — `muse-ember-1.1` (`crates/wave-core/src/value.rs:171-199`)
- **Medium:** Commutative UPDATE reports affected rows / `RETURNING` when `WHERE` failed (1) — `claude-haiku-5-5#medium`
- **Medium:** FK constraint checked against stale snapshot (orphaned rows under Snapshot isolation) (1) — `qwen3.8-flash`
- **Medium:** `postinstall` downloads and installs executable `.node` binary without checksum by default (1) — `qwen3.8-flash`
- **Medium:** Autocommit conflict retries `sleep()` inside libuv worker threads (1) — `qwen3.8-flash`
- **Medium:** JSON columns reject/corrupt valid JSON objects using reserved `$int`/`$blob` keys (1) — `subq-savant-1.5#high`
- **Medium:** Auto-increment counters not crash-safe; deleted IDs reused after `kill -9` (1) — `subq-savant-1.5#high`
- **Medium:** CTEs not visible in right-hand branch of `UNION` (1) — `subq-savant-1.5#high`
- **Medium:** Materialized subquery and CTE results deep-cloned before execution (1) — `subq-savant-1.5#high`
- **Low:** `ORDER BY ... LIMIT` materializes and sorts full result before truncating (1) — `muse-ember-1.1`
- **Low:** Leader-fence verification does synchronous file I/O on every request and commit (1) — `glm-5.3-flash` (`packages/wavedb/src/server.ts:297-302`)
- **Low:** Window `SUM()` returns `0` instead of `NULL` for leading/all-NULL rows (1) — `subq-savant-1.5#high`
- **Low:** Studio "Add column" with "Nullable" unchecked always fails (1) — `subq-savant-1.5#high`
- **Low:** Multiple `QueryLog` instances on one data path overwrite each other's metrics (1) — `subq-savant-1.5#high`
- **Low:** Session signing key file creation is non-atomic and accepts empty key (1) — `subq-savant-1.5#high`
- **Low:** Unbounded FK preview cache retains every hovered query result in Studio (1) — `subq-savant-1.5#high`
- **Low:** Valid SQL errors when select-list alias references a subquery (1) — `qwen3.8-flash`
- **Low:** Qualified CTE reference inside derived table falsely rejected (1) — `qwen3.8-flash`
- **Low:** `vacuum` can accumulate an unbounded batch when removing tombstones (1) — `qwen3.8-flash`
