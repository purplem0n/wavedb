//! Standalone Rust benchmark for `wave-core` (zero N-API/JS overhead).
//!
//! Run with:
//!   cargo bench --bench large_bench -- --scale quick|medium|large [--json <path>]

use serde_json::{json, Value as JsonValue};
use std::env;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tempfile::tempdir;
use wave_core::{Db, Durability, Isolation, Options, Value};

#[derive(Clone, Copy, Debug)]
struct ScaleConfig {
    name: &'static str,
    bulk_rows: usize,
    batch_size: usize,
    write_ops_per_thread: usize,
    write_threads: &'static [usize],
    read_threads: usize,
    read_ops_per_thread: usize,
    scan_ops_per_thread: usize,
    agg_ops: usize,
    churn_threads: usize,
    churn_ops_per_thread: usize,
    cache_bytes: u64,
}

const QUICK: ScaleConfig = ScaleConfig {
    name: "quick",
    bulk_rows: 100_000,
    batch_size: 200,
    write_ops_per_thread: 250,
    write_threads: &[1, 4, 8, 16],
    read_threads: 8,
    read_ops_per_thread: 2_000,
    scan_ops_per_thread: 400,
    agg_ops: 3,
    churn_threads: 8,
    churn_ops_per_thread: 500,
    cache_bytes: 64 << 20,
};

const MEDIUM: ScaleConfig = ScaleConfig {
    name: "medium",
    bulk_rows: 500_000,
    batch_size: 250,
    write_ops_per_thread: 500,
    write_threads: &[1, 4, 8, 16],
    read_threads: 8,
    read_ops_per_thread: 5_000,
    scan_ops_per_thread: 1_000,
    agg_ops: 3,
    churn_threads: 8,
    churn_ops_per_thread: 1_500,
    cache_bytes: 128 << 20,
};

const LARGE: ScaleConfig = ScaleConfig {
    name: "large",
    bulk_rows: 2_000_000,
    batch_size: 500,
    write_ops_per_thread: 1_000,
    write_threads: &[1, 4, 8, 16],
    read_threads: 16,
    read_ops_per_thread: 10_000,
    scan_ops_per_thread: 2_000,
    agg_ops: 3,
    churn_threads: 16,
    churn_ops_per_thread: 2_500,
    cache_bytes: 256 << 20,
};

#[derive(Clone, Debug)]
struct BenchResult {
    name: String,
    ops: u64,
    rows: u64,
    elapsed_ms: f64,
    ops_per_sec: f64,
    rows_per_sec: f64,
    p50_ms: f64,
    p95_ms: f64,
    p99_ms: f64,
    p999_ms: f64,
    commits: u64,
    fsyncs: u64,
    commits_per_fsync: f64,
    conflicts: u64,
    disk_bytes: u64,
}

impl BenchResult {
    fn to_json(&self) -> JsonValue {
        json!({
            "name": self.name,
            "ops": self.ops,
            "rows": self.rows,
            "elapsed_ms": round2(self.elapsed_ms),
            "ops_per_sec": round2(self.ops_per_sec),
            "rows_per_sec": round2(self.rows_per_sec),
            "p50_ms": round4(self.p50_ms),
            "p95_ms": round4(self.p95_ms),
            "p99_ms": round4(self.p99_ms),
            "p999_ms": round4(self.p999_ms),
            "commits": self.commits,
            "fsyncs": self.fsyncs,
            "commits_per_fsync": round2(self.commits_per_fsync),
            "conflicts": self.conflicts,
            "disk_bytes": self.disk_bytes,
        })
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn percentile_ms(samples_ns: &mut [u64], pct: f64) -> f64 {
    if samples_ns.is_empty() {
        return 0.0;
    }
    let idx = ((samples_ns.len() as f64 - 1.0) * pct).round() as usize;
    samples_ns[idx.min(samples_ns.len() - 1)] as f64 / 1_000_000.0
}

fn finalize_result(
    name: impl Into<String>,
    ops: u64,
    rows: u64,
    elapsed_ms: f64,
    mut samples_ns: Vec<u64>,
    commits: u64,
    fsyncs: u64,
    conflicts: u64,
    disk_bytes: u64,
) -> BenchResult {
    samples_ns.sort_unstable();
    let secs = (elapsed_ms / 1000.0).max(1e-9);
    let commits_per_fsync = if fsyncs > 0 {
        commits as f64 / fsyncs as f64
    } else {
        0.0
    };
    BenchResult {
        name: name.into(),
        ops,
        rows,
        elapsed_ms,
        ops_per_sec: ops as f64 / secs,
        rows_per_sec: rows as f64 / secs,
        p50_ms: percentile_ms(&mut samples_ns, 0.50),
        p95_ms: percentile_ms(&mut samples_ns, 0.95),
        p99_ms: percentile_ms(&mut samples_ns, 0.99),
        p999_ms: percentile_ms(&mut samples_ns, 0.999),
        commits,
        fsyncs,
        commits_per_fsync,
        conflicts,
        disk_bytes,
    }
}

fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total += dir_size_bytes(&p);
            } else if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    total
}

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_usize(&mut self, bound: usize) -> usize {
        (self.next_u64() as usize) % bound.max(1)
    }

    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
}

/// Gray et al. 1994 Zipfian generator (`theta = 0.99`) producing keys in `[1, n]`.
struct Zipfian {
    n: usize,
    alpha: f64,
    zetan: f64,
    zeta2: f64,
    eta: f64,
}

impl Zipfian {
    fn new(n: usize, theta: f64) -> Self {
        let n = n.max(1);
        let alpha = 1.0 / (1.0 - theta);
        let zetan = Self::zeta(n, theta);
        let zeta2 = Self::zeta(2, theta);
        let eta = (1.0 - (2.0 / n as f64).powf(1.0 - theta)) / (1.0 - zeta2 / zetan);
        Self { n, alpha, zetan, zeta2, eta }
    }

    fn zeta(n: usize, theta: f64) -> f64 {
        let mut sum = 0.0;
        for i in 1..=n {
            sum += 1.0 / (i as f64).powf(theta);
        }
        sum
    }

    fn next_id(&self, rng: &mut Rng) -> i64 {
        let u = rng.next_f64();
        let uz = u * self.zetan;
        let idx = if uz < 1.0 {
            0
        } else if uz < self.zeta2 {
            1
        } else {
            (self.n as f64 * (self.eta * u - self.eta + 1.0).powf(self.alpha)) as usize
        };
        (idx.min(self.n - 1) + 1) as i64
    }
}

fn assert_explain_contains(db: &Db, sql: &str, expected: &str) {
    let res = db.execute_sql(&format!("EXPLAIN {sql}"), &[]).expect("explain");
    let plan = res
        .rows
        .first()
        .and_then(|r| r.first())
        .and_then(|v| match v {
            Value::Text(s) => Some(s.as_str()),
            _ => None,
        })
        .unwrap_or("");
    assert!(
        plan.contains(expected),
        "expected EXPLAIN for `{sql}` to contain `{expected}`, got `{plan}`"
    );
}

fn parse_args() -> (ScaleConfig, Option<String>) {
    let mut scale = QUICK;
    let mut json_path: Option<String> = None;
    let args: Vec<String> = env::args().collect();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--scale" if i + 1 < args.len() => {
                scale = match args[i + 1].as_str() {
                    "quick" => QUICK,
                    "medium" => MEDIUM,
                    "large" => LARGE,
                    other => {
                        eprintln!("Unknown scale '{other}', expected quick|medium|large");
                        std::process::exit(2);
                    }
                };
                i += 2;
            }
            "--json" if i + 1 < args.len() => {
                json_path = Some(args[i + 1].clone());
                i += 2;
            }
            "--bench" => {
                // Passed automatically by `cargo bench`
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }
    (scale, json_path)
}

fn open_db(path: &Path, durability: Durability, cache_bytes: u64) -> Db {
    Db::open(
        path,
        Options {
            durability,
            cache_bytes,
            temporary: false,
        },
    )
    .expect("open db")
}

fn setup_schema(db: &Db) {
    db.execute_sql(
        "CREATE TABLE items (
            id INT PRIMARY KEY,
            sku TEXT NOT NULL UNIQUE,
            category INT NOT NULL,
            price INT NOT NULL,
            qty INT NOT NULL,
            payload TEXT NOT NULL
        )",
        &[],
    )
    .expect("create table");
    db.execute_sql("CREATE INDEX items_category_idx ON items (category)", &[])
        .expect("create index");
}

fn build_batch_insert_sql(start_id: usize, count: usize) -> String {
    let mut sql = String::with_capacity(count * 64 + 64);
    sql.push_str("INSERT INTO items (id, sku, category, price, qty, payload) VALUES ");
    for i in 0..count {
        if i > 0 {
            sql.push(',');
        }
        let id = start_id + i;
        let cat = id % 100;
        let price = 100 + ((id * 37) % 10_000);
        let qty = (id * 13) % 500;
        use std::fmt::Write;
        let _ = write!(
            sql,
            "({id},'sku-{id:08}',{cat},{price},{qty},'payload-{id:08}-abcdefgh')"
        );
    }
    sql
}

fn bench_bulk_insert(db: &Db, cfg: ScaleConfig) -> BenchResult {
    let s0 = db.engine().stats();
    let mut samples_ns = Vec::with_capacity((cfg.bulk_rows / cfg.batch_size) + 1);
    let t0 = Instant::now();
    let mut inserted = 0usize;
    let mut ops = 0u64;

    while inserted < cfg.bulk_rows {
        let count = cfg.batch_size.min(cfg.bulk_rows - inserted);
        let sql = build_batch_insert_sql(inserted + 1, count);
        let op_start = Instant::now();
        db.execute_sql(&sql, &[]).expect("bulk insert batch");
        samples_ns.push(op_start.elapsed().as_nanos() as u64);
        inserted += count;
        ops += 1;
    }

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let disk_bytes = dir_size_bytes(db.engine().path());
    finalize_result(
        format!("bulk_insert_async_{}", cfg.bulk_rows),
        ops,
        inserted as u64,
        elapsed_ms,
        samples_ns,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_concurrent_writes(
    cfg: ScaleConfig,
    durability: Durability,
    workers: usize,
) -> BenchResult {
    let dir = tempdir().expect("tempdir");
    let db_path = dir.path().join("cw.wave");
    let db = open_db(&db_path, durability, cfg.cache_bytes);
    setup_schema(&db);

    let s0 = db.engine().stats();
    let ops_per = cfg.write_ops_per_thread;
    let all_samples: Vec<Vec<u64>>;
    let t0 = Instant::now();

    all_samples = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|w| {
                let db = db.clone();
                scope.spawn(move || {
                    let mut samples = Vec::with_capacity(ops_per);
                    let base = w * 1_000_000 + 1;
                    for i in 0..ops_per {
                        let id = (base + i) as i64;
                        let sku = format!("w{w}-{id:08}");
                        let cat = (id % 100) as i64;
                        let price = (100 + (id % 5000)) as i64;
                        let qty = (id % 250) as i64;
                        let op_start = Instant::now();
                        db.execute_sql(
                            "INSERT INTO items (id, sku, category, price, qty, payload) VALUES ($1, $2, $3, $4, $5, 'cw-payload')",
                            &[
                                Value::Int(id),
                                Value::Text(sku),
                                Value::Int(cat),
                                Value::Int(price),
                                Value::Int(qty),
                            ],
                        )
                        .expect("concurrent write");
                        samples.push(op_start.elapsed().as_nanos() as u64);
                    }
                    samples
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let conflicts = s1.conflicts - s0.conflicts;
    assert_eq!(
        conflicts, 0,
        "expected 0 conflicts in disjoint concurrent writes"
    );
    let disk_bytes = dir_size_bytes(&db_path);
    let mut flat = Vec::with_capacity(workers * ops_per);
    for v in all_samples {
        flat.extend(v);
    }
    let total_ops = (workers * ops_per) as u64;
    let mode = match durability {
        Durability::Async => "async",
        Durability::Sync => "sync",
    };
    finalize_result(
        format!("concurrent_write_{mode}_w{workers}"),
        total_ops,
        total_ops,
        elapsed_ms,
        flat,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_point_lookups(db: &Db, cfg: ScaleConfig, zipf: bool) -> BenchResult {
    assert_explain_contains(
        db,
        "SELECT id, sku, category, price, qty FROM items WHERE id = 1",
        "PRIMARY KEY",
    );
    let workers = cfg.read_threads;
    let ops_per = cfg.read_ops_per_thread;
    let max_id = cfg.bulk_rows;
    let zipf_gen = if zipf {
        Some(Arc::new(Zipfian::new(max_id, 0.99)))
    } else {
        None
    };
    let s0 = db.engine().stats();
    let t0 = Instant::now();

    let all_samples: Vec<Vec<u64>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|w| {
                let db = db.clone();
                let zipf_gen = zipf_gen.clone();
                scope.spawn(move || {
                    let mut rng = Rng::new((w as u64 + 1) * 0x9E37_79B9_7F4A_7C15);
                    let mut samples = Vec::with_capacity(ops_per);
                    for _ in 0..ops_per {
                        let id = if let Some(ref z) = zipf_gen {
                            z.next_id(&mut rng)
                        } else {
                            (rng.next_usize(max_id) + 1) as i64
                        };
                        let op_start = Instant::now();
                        let res = db
                            .execute_sql(
                                "SELECT id, sku, category, price, qty FROM items WHERE id = $1",
                                &[Value::Int(id)],
                            )
                            .expect("point lookup");
                        assert_eq!(res.rows.len(), 1);
                        samples.push(op_start.elapsed().as_nanos() as u64);
                    }
                    samples
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let disk_bytes = dir_size_bytes(db.engine().path());
    let mut flat = Vec::with_capacity(workers * ops_per);
    for v in all_samples {
        flat.extend(v);
    }
    let total_ops = (workers * ops_per) as u64;
    let label = if zipf {
        "point_lookup_zipf"
    } else {
        "point_lookup_uniform"
    };
    finalize_result(
        format!("{label}_t{workers}"),
        total_ops,
        total_ops,
        elapsed_ms,
        flat,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_secondary_index_lookup(db: &Db, cfg: ScaleConfig) -> BenchResult {
    assert_explain_contains(
        db,
        "SELECT id, price FROM items WHERE category = 1 LIMIT 100",
        "INDEX items_category_idx",
    );
    let workers = cfg.read_threads;
    let ops_per = cfg.scan_ops_per_thread;
    let s0 = db.engine().stats();
    let total_rows = Arc::new(AtomicU64::new(0));
    let t0 = Instant::now();

    let all_samples: Vec<Vec<u64>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|w| {
                let db = db.clone();
                let total_rows = Arc::clone(&total_rows);
                scope.spawn(move || {
                    let mut rng = Rng::new((w as u64 + 7) * 0x517C_C1B7_2722_0A95);
                    let mut samples = Vec::with_capacity(ops_per);
                    let mut local_rows = 0u64;
                    for _ in 0..ops_per {
                        let cat = rng.next_usize(100) as i64;
                        let op_start = Instant::now();
                        let res = db
                            .execute_sql(
                                "SELECT id, price FROM items WHERE category = $1 LIMIT 100",
                                &[Value::Int(cat)],
                            )
                            .expect("secondary index lookup");
                        assert_eq!(res.rows.len(), 100);
                        local_rows += res.rows.len() as u64;
                        samples.push(op_start.elapsed().as_nanos() as u64);
                    }
                    total_rows.fetch_add(local_rows, Ordering::Relaxed);
                    samples
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let disk_bytes = dir_size_bytes(db.engine().path());
    let mut flat = Vec::with_capacity(workers * ops_per);
    for v in all_samples {
        flat.extend(v);
    }
    let total_ops = (workers * ops_per) as u64;
    finalize_result(
        format!("secondary_idx_lookup_t{workers}"),
        total_ops,
        total_rows.load(Ordering::Relaxed),
        elapsed_ms,
        flat,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_range_scan(db: &Db, cfg: ScaleConfig) -> BenchResult {
    assert_explain_contains(
        db,
        "SELECT id, category, price, qty FROM items WHERE id >= 1 AND id < 101",
        "PRIMARY KEY",
    );
    let workers = cfg.read_threads;
    let ops_per = cfg.scan_ops_per_thread;
    let max_start = cfg.bulk_rows.saturating_sub(101).max(1);
    let s0 = db.engine().stats();
    let total_rows = Arc::new(AtomicU64::new(0));
    let t0 = Instant::now();

    let all_samples: Vec<Vec<u64>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|w| {
                let db = db.clone();
                let total_rows = Arc::clone(&total_rows);
                scope.spawn(move || {
                    let mut rng = Rng::new((w as u64 + 13) * 0xBF58_476D_1CE4_E5B9);
                    let mut samples = Vec::with_capacity(ops_per);
                    let mut local_rows = 0u64;
                    for _ in 0..ops_per {
                        let lo = (rng.next_usize(max_start) + 1) as i64;
                        let hi = lo + 100;
                        let op_start = Instant::now();
                        let res = db
                            .execute_sql(
                                "SELECT id, category, price, qty FROM items WHERE id >= $1 AND id < $2",
                                &[Value::Int(lo), Value::Int(hi)],
                            )
                            .expect("range scan");
                        assert_eq!(res.rows.len(), 100);
                        local_rows += res.rows.len() as u64;
                        samples.push(op_start.elapsed().as_nanos() as u64);
                    }
                    total_rows.fetch_add(local_rows, Ordering::Relaxed);
                    samples
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let disk_bytes = dir_size_bytes(db.engine().path());
    let mut flat = Vec::with_capacity(workers * ops_per);
    for v in all_samples {
        flat.extend(v);
    }
    let total_ops = (workers * ops_per) as u64;
    finalize_result(
        format!("range_scan_100_t{workers}"),
        total_ops,
        total_rows.load(Ordering::Relaxed),
        elapsed_ms,
        flat,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_group_by_agg(db: &Db, cfg: ScaleConfig) -> BenchResult {
    let s0 = db.engine().stats();
    let mut samples_ns = Vec::with_capacity(cfg.agg_ops);
    let t0 = Instant::now();
    for _ in 0..cfg.agg_ops {
        let op_start = Instant::now();
        let res = db
            .execute_sql(
                "SELECT category, COUNT(*), SUM(price), AVG(qty) FROM items GROUP BY category ORDER BY category",
                &[],
            )
            .expect("group by agg");
        assert_eq!(res.rows.len(), 100);
        let total_cnt: i64 = res
            .rows
            .iter()
            .map(|r| match r[1] {
                Value::Int(n) => n,
                _ => panic!("expected Int count"),
            })
            .sum();
        assert_eq!(total_cnt as usize, cfg.bulk_rows);
        samples_ns.push(op_start.elapsed().as_nanos() as u64);
    }
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();
    let disk_bytes = dir_size_bytes(db.engine().path());
    finalize_result(
        "full_table_group_by_agg",
        cfg.agg_ops as u64,
        (cfg.agg_ops * cfg.bulk_rows) as u64,
        elapsed_ms,
        samples_ns,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_bytes,
    )
}

fn bench_hot_row_churn_and_maintenance(cfg: ScaleConfig) -> (BenchResult, JsonValue) {
    let dir = tempdir().expect("tempdir");
    let db_path = dir.path().join("churn.wave");
    let db = open_db(&db_path, Durability::Async, cfg.cache_bytes);
    setup_schema(&db);

    // Seed 100 hot rows
    let seed_sql = build_batch_insert_sql(1, 100);
    db.execute_sql(&seed_sql, &[]).expect("seed hot rows");

    let s0 = db.engine().stats();
    let workers = cfg.churn_threads;
    let ops_per = cfg.churn_ops_per_thread;
    let t0 = Instant::now();

    let all_samples: Vec<Vec<u64>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|w| {
                let db = db.clone();
                scope.spawn(move || {
                    let mut rng = Rng::new((w as u64 + 31) * 0x94D0_49BB_1331_11EB);
                    let mut samples = Vec::with_capacity(ops_per);
                    for i in 0..ops_per {
                        // Contend on hot rows 1..=10
                        let id = (rng.next_usize(10) + 1) as i64;
                        let new_qty = ((w * ops_per + i) % 10_000) as i64;
                        let op_start = Instant::now();
                        db.execute_sql(
                            "UPDATE items SET qty = $1 WHERE id = $2",
                            &[Value::Int(new_qty), Value::Int(id)],
                        )
                        .expect("hot row update");
                        samples.push(op_start.elapsed().as_nanos() as u64);
                    }
                    samples
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let s1 = db.engine().stats();

    let _ = db.engine().flush();
    let disk_before_vacuum = dir_size_bytes(&db_path);
    let vac_t0 = Instant::now();
    let pruned_versions = db.engine().vacuum().expect("vacuum");
    let vacuum_ms = vac_t0.elapsed().as_secs_f64() * 1000.0;
    let disk_after_vacuum = dir_size_bytes(&db_path);

    let cmp_t0 = Instant::now();
    db.engine().compact().expect("compact");
    let compact_ms = cmp_t0.elapsed().as_secs_f64() * 1000.0;
    let disk_after_compact = dir_size_bytes(&db_path);

    // Quick sanity read via explicit Snapshot txn
    let mut tx = db.begin(Isolation::Snapshot);
    let cnt = tx.execute_sql("SELECT COUNT(*) FROM items", &[]).expect("count");
    tx.commit().expect("commit count");
    assert!(!cnt.rows.is_empty());

    let mut flat = Vec::with_capacity(workers * ops_per);
    for v in all_samples {
        flat.extend(v);
    }
    let total_ops = (workers * ops_per) as u64;
    let res = finalize_result(
        format!("hot_row_churn_t{workers}"),
        total_ops,
        total_ops,
        elapsed_ms,
        flat,
        s1.commits - s0.commits,
        s1.fsyncs - s0.fsyncs,
        s1.conflicts - s0.conflicts,
        disk_after_compact,
    );
    let maintenance = json!({
        "pruned_versions": pruned_versions,
        "vacuum_ms": round2(vacuum_ms),
        "compact_ms": round2(compact_ms),
        "disk_before_vacuum_bytes": disk_before_vacuum,
        "disk_after_vacuum_bytes": disk_after_vacuum,
        "disk_after_compact_bytes": disk_after_compact,
    });
    (res, maintenance)
}

fn print_table(results: &[BenchResult]) {
    println!(
        "{:<30} {:>10} {:>11} {:>11} {:>8} {:>8} {:>8} {:>8} {:>9} {:>8} {:>10} {:>11}",
        "Benchmark",
        "Ops",
        "Ops/sec",
        "Rows/sec",
        "p50(ms)",
        "p95(ms)",
        "p99(ms)",
        "p999(ms)",
        "Commits",
        "Fsyncs",
        "Cmp/Fsync",
        "Disk(MB)"
    );
    println!("{}", "-".repeat(145));
    for r in results {
        println!(
            "{:<30} {:>10} {:>11.1} {:>11.1} {:>8.3} {:>8.3} {:>8.3} {:>8.3} {:>9} {:>8} {:>10.2} {:>11.2}",
            r.name,
            r.ops,
            r.ops_per_sec,
            r.rows_per_sec,
            r.p50_ms,
            r.p95_ms,
            r.p99_ms,
            r.p999_ms,
            r.commits,
            r.fsyncs,
            r.commits_per_fsync,
            r.disk_bytes as f64 / (1024.0 * 1024.0),
        );
    }
}

fn main() {
    let (cfg, json_path) = parse_args();
    println!(
        "wave-core large_bench | scale={} | bulk_rows={} | cache={}MB",
        cfg.name,
        cfg.bulk_rows,
        cfg.cache_bytes >> 20
    );
    println!();

    let mut results = Vec::new();

    // 1. Bulk batched inserts (also serves as dataset for read benchmarks)
    let main_dir = tempdir().expect("tempdir");
    let main_path = main_dir.path().join("main.wave");
    let main_db = open_db(&main_path, Durability::Async, cfg.cache_bytes);
    setup_schema(&main_db);
    results.push(bench_bulk_insert(&main_db, cfg));

    // 2. Multi-threaded disjoint concurrent writes (Async & Sync)
    for &w in cfg.write_threads {
        results.push(bench_concurrent_writes(cfg, Durability::Async, w));
    }
    for &w in cfg.write_threads {
        results.push(bench_concurrent_writes(cfg, Durability::Sync, w));
    }

    // 3. Multi-threaded reads, scans, and GROUP BY aggregate
    results.push(bench_point_lookups(&main_db, cfg, false));
    results.push(bench_point_lookups(&main_db, cfg, true));
    results.push(bench_secondary_index_lookup(&main_db, cfg));
    results.push(bench_range_scan(&main_db, cfg));
    results.push(bench_group_by_agg(&main_db, cfg));

    // 4. Hot-row contention + MVCC churn -> vacuum() -> compact()
    let (churn_res, maintenance) = bench_hot_row_churn_and_maintenance(cfg);
    results.push(churn_res);

    print_table(&results);
    println!();
    println!(
        "Maintenance: pruned_versions={} | vacuum={}ms | compact={}ms | disk: {} -> {} -> {} bytes",
        maintenance["pruned_versions"],
        maintenance["vacuum_ms"],
        maintenance["compact_ms"],
        maintenance["disk_before_vacuum_bytes"],
        maintenance["disk_after_vacuum_bytes"],
        maintenance["disk_after_compact_bytes"],
    );

    if let Some(path) = json_path {
        let doc = json!({
            "scale": cfg.name,
            "bulk_rows": cfg.bulk_rows,
            "results": results.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
            "maintenance": maintenance,
        });
        let raw = Path::new(&path);
        let out_path = if raw.is_relative()
            && !raw.parent().map(|p| p.as_os_str().is_empty() || p.exists()).unwrap_or(true)
        {
            if let Some(ws_root) = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .and_then(|p| p.parent())
            {
                let candidate = ws_root.join(raw);
                if candidate.parent().map(|p| p.exists()).unwrap_or(false) {
                    candidate
                } else {
                    raw.to_path_buf()
                }
            } else {
                raw.to_path_buf()
            }
        } else {
            raw.to_path_buf()
        };
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).expect("create json parent dir");
            }
        }
        fs::write(&out_path, serde_json::to_string_pretty(&doc).unwrap()).expect("write json");
        println!("Wrote JSON report to {}", out_path.display());
    }
}
