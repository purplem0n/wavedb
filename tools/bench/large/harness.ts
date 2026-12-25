// Benchmark harness: DB lifecycle, latency/resource/engine telemetry, and concurrent/timed runners.

import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  wave,
  type Database,
  type DbStats,
  type SchemaMap,
} from "../../../packages/wavedb/src/index.ts";
import type {
  BenchEntry,
  EngineDelta,
  LatencyStats,
  ResourceStats,
} from "./types.ts";

export interface BenchDbHandle<S extends SchemaMap> {
  db: Database<S>;
  path: string;
  closeAndRemove: () => Promise<void>;
  closeOnly: () => Promise<void>;
}

export interface OpenBenchDbOpts {
  durability?: "sync" | "async";
  queryLog?: boolean;
  cacheMb?: number;
  push?: boolean;
}

/**
 * Open a WaveDB instance under `baseDir/<name>.wave`.
 * Defaults `queryLog: false` so Studio query logging never distorts benchmark timings.
 * Does not remove existing data on open so cold-reopen benchmarks can reopen the same name.
 */
export async function openBenchDb<S extends SchemaMap>(
  baseDir: string,
  name: string,
  schema: S,
  opts: OpenBenchDbOpts = {},
): Promise<BenchDbHandle<S>> {
  mkdirSync(baseDir, { recursive: true });
  const dbPath = join(baseDir, `${name}.wave`);
  const db = await wave(dbPath, {
    schema,
    durability: opts.durability ?? "async",
    queryLog: opts.queryLog ?? false,
    ...(opts.cacheMb !== undefined ? { cacheMb: opts.cacheMb } : {}),
    ...(opts.push !== undefined ? { push: opts.push } : {}),
  });

  return {
    db,
    path: dbPath,
    closeOnly: async () => {
      await db.close();
    },
    closeAndRemove: async () => {
      await db.close();
      rmSync(dbPath, { recursive: true, force: true });
    },
  };
}

/** Recursively compute total disk usage of a directory (or file) in bytes. */
export function dirSizeBytes(dirPath: string): number {
  if (!existsSync(dirPath)) return 0;
  let total = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let st;
    try {
      st = statSync(cur);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      let entries: string[];
      try {
        entries = readdirSync(cur);
      } catch {
        continue;
      }
      for (const e of entries) {
        stack.push(join(cur, e));
      }
    } else if (st.isFile()) {
      total += st.size;
    }
  }
  return total;
}

/** Current process resident set size in MiB. */
export function rssMB(): number {
  return Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
}

function roundMs(v: number): number {
  return Number(v.toFixed(4));
}

/** Compute exact latency percentiles and summary stats from millisecond samples. */
export function computeLatency(samples: Float64Array): LatencyStats {
  const count = samples.length;
  if (count === 0) {
    return {
      count: 0,
      minMs: 0,
      meanMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      p999Ms: 0,
      maxMs: 0,
    };
  }
  const sorted = samples.slice().sort();
  let sum = 0;
  for (let i = 0; i < count; i++) sum += sorted[i]!;
  const pct = (p: number) => sorted[Math.min(count - 1, Math.floor((count - 1) * p))]!;
  return {
    count,
    minMs: roundMs(sorted[0]!),
    meanMs: roundMs(sum / count),
    p50Ms: roundMs(pct(0.5)),
    p95Ms: roundMs(pct(0.95)),
    p99Ms: roundMs(pct(0.99)),
    p999Ms: roundMs(pct(0.999)),
    maxMs: roundMs(sorted[count - 1]!),
  };
}

/** Compute per-benchmark engine counter deltas from DbStats snapshots. */
export function diffStats(before: DbStats, after: DbStats): EngineDelta {
  const commits = Math.max(0, after.commits - before.commits);
  const conflicts = Math.max(0, after.conflicts - before.conflicts);
  const rollbacks = Math.max(0, after.rollbacks - before.rollbacks);
  const fsyncs = Math.max(0, after.fsyncs - before.fsyncs);
  return {
    commits,
    conflicts,
    rollbacks,
    fsyncs,
    ...(fsyncs > 0 ? { commitsPerFsync: Number((commits / fsyncs).toFixed(2)) } : {}),
  };
}

export interface RunConcurrentOpts {
  suite: string;
  scenario: string;
  db: Database<any>;
  dbPath?: string;
  datasetRows: number;
  workers: number;
  ops: number;
  durability: "sync" | "async";
  isolation?: "snapshot" | "serializable";
  /** Optional warmup callback executed once before timing starts. */
  warmup?: () => Promise<unknown>;
  /** Per-operation callback receiving global op index in [0, ops) and worker id in [0, workers). */
  op: (opIndex: number, workerId: number) => Promise<unknown>;
  /** Total rows processed across all ops (optional, computes rowsPerSec). */
  rowsProcessed?: number;
  /** Total bytes processed across all ops (optional, computes mbPerSec). */
  bytesProcessed?: number;
  /** Maximum latency samples retained in memory (default 200,000). */
  maxSamples?: number;
  note?: string;
}

/** Run `ops` operations across `workers` concurrent async tasks with full latency, RSS, disk, and engine stats. */
export async function runConcurrent(opts: RunConcurrentOpts): Promise<BenchEntry> {
  const {
    suite,
    scenario,
    db,
    dbPath,
    datasetRows,
    workers,
    ops,
    durability,
    isolation,
    warmup,
    op,
    rowsProcessed,
    bytesProcessed,
    note,
  } = opts;

  if (warmup) {
    await warmup();
  }

  const maxSamples = Math.max(1, opts.maxSamples ?? 200_000);
  const stride = ops > maxSamples ? Math.ceil(ops / maxSamples) : 1;
  const sampleCap = stride === 1 ? ops : Math.ceil(ops / stride);
  const samples = new Float64Array(sampleCap);
  let sampleCount = 0;

  const rssBeforeMB = rssMB();
  let rssPeakMB = rssBeforeMB;
  const rssTimer = setInterval(() => {
    const cur = rssMB();
    if (cur > rssPeakMB) rssPeakMB = cur;
  }, 100);
  if (typeof rssTimer === "object" && "unref" in rssTimer && typeof rssTimer.unref === "function") {
    rssTimer.unref();
  }

  const statsBefore = await db.stats();
  let next = 0;
  const t0 = performance.now();

  try {
    await Promise.all(
      Array.from({ length: Math.max(1, workers) }, async (_, workerId) => {
        for (;;) {
          const i = next++;
          if (i >= ops) return;
          if (stride === 1 || i % stride === 0) {
            const s = performance.now();
            await op(i, workerId);
            const dt = performance.now() - s;
            const slot = stride === 1 ? i : Math.floor(i / stride);
            if (slot < samples.length) {
              samples[slot] = dt;
              sampleCount++;
            }
          } else {
            await op(i, workerId);
          }
        }
      }),
    );
  } finally {
    clearInterval(rssTimer);
  }

  const seconds = Math.max((performance.now() - t0) / 1000, 1e-9);
  const statsAfter = await db.stats();
  const rssAfterMB = rssMB();
  if (rssAfterMB > rssPeakMB) rssPeakMB = rssAfterMB;

  const dirBytes = dbPath ? dirSizeBytes(dbPath) : statsAfter.diskBytes;
  const diskBytes = statsAfter.diskBytes;
  const resources: ResourceStats = {
    rssBeforeMB,
    rssPeakMB,
    rssAfterMB,
    diskBytes,
    dirBytes,
    ...(datasetRows > 0 ? { bytesPerRow: Number((dirBytes / datasetRows).toFixed(2)) } : {}),
  };

  const usedSamples = sampleCount === samples.length ? samples : samples.subarray(0, sampleCount);
  const latency = computeLatency(usedSamples);
  const engine = diffStats(statsBefore, statsAfter);

  const entry: BenchEntry = {
    suite,
    scenario,
    datasetRows,
    workers,
    durability,
    ...(isolation ? { isolation } : {}),
    ops,
    ...(rowsProcessed !== undefined ? { rowsProcessed } : {}),
    seconds: Number(seconds.toFixed(4)),
    opsPerSec: Math.round(ops / seconds),
    ...(rowsProcessed !== undefined ? { rowsPerSec: Math.round(rowsProcessed / seconds) } : {}),
    ...(bytesProcessed !== undefined
      ? { mbPerSec: Number((bytesProcessed / (1024 * 1024) / seconds).toFixed(2)) }
      : {}),
    latency,
    resources,
    engine,
    ...(note ? { note } : {}),
  };

  return entry;
}

export interface TimedPhaseResult {
  ops?: number;
  rowsProcessed?: number;
  bytesProcessed?: number;
  datasetRows?: number;
  note?: string;
  latency?: LatencyStats;
  db?: Database<any>;
}

export interface RunTimedPhaseOpts {
  suite: string;
  scenario: string;
  db?: Database<any>;
  dbPath?: string;
  datasetRows: number;
  workers?: number;
  durability: "sync" | "async";
  isolation?: "snapshot" | "serializable";
  ops?: number;
  rowsProcessed?: number;
  bytesProcessed?: number;
  note?: string;
  fn: () => Promise<TimedPhaseResult | void>;
}

/** Time a single coarse phase (bulk ingest, backfill, vacuum, compact, cold reopen) with RSS/disk/engine telemetry. */
export async function runTimedPhase(opts: RunTimedPhaseOpts): Promise<BenchEntry> {
  const {
    suite,
    scenario,
    dbPath,
    durability,
    isolation,
    fn,
  } = opts;
  const workers = opts.workers ?? 1;

  const rssBeforeMB = rssMB();
  let rssPeakMB = rssBeforeMB;
  const rssTimer = setInterval(() => {
    const cur = rssMB();
    if (cur > rssPeakMB) rssPeakMB = cur;
  }, 100);
  if (typeof rssTimer === "object" && "unref" in rssTimer && typeof rssTimer.unref === "function") {
    rssTimer.unref();
  }

  let statsBefore: DbStats | undefined;
  if (opts.db) {
    try {
      statsBefore = await opts.db.stats();
    } catch {
      statsBefore = undefined;
    }
  }

  const t0 = performance.now();
  let res: TimedPhaseResult | void;
  try {
    res = await fn();
  } finally {
    clearInterval(rssTimer);
  }
  const seconds = Math.max((performance.now() - t0) / 1000, 1e-9);

  const activeDb = res?.db ?? opts.db;
  let statsAfter: DbStats | undefined;
  if (activeDb) {
    try {
      statsAfter = await activeDb.stats();
    } catch {
      statsAfter = undefined;
    }
  }

  const rssAfterMB = rssMB();
  if (rssAfterMB > rssPeakMB) rssPeakMB = rssAfterMB;

  const datasetRows = res?.datasetRows ?? opts.datasetRows;
  const ops = res?.ops ?? opts.ops ?? 1;
  const rowsProcessed = res?.rowsProcessed ?? opts.rowsProcessed;
  const bytesProcessed = res?.bytesProcessed ?? opts.bytesProcessed;
  const note = res?.note ?? opts.note;

  const diskBytes = statsAfter?.diskBytes ?? 0;
  const dirBytes = dbPath ? dirSizeBytes(dbPath) : diskBytes;
  const effectiveRows = datasetRows > 0 ? datasetRows : (rowsProcessed ?? 0);
  const resources: ResourceStats = {
    rssBeforeMB,
    rssPeakMB,
    rssAfterMB,
    diskBytes,
    dirBytes,
    ...(effectiveRows > 0 && dirBytes > 0
      ? { bytesPerRow: Number((dirBytes / effectiveRows).toFixed(2)) }
      : {}),
  };

  const engine =
    statsBefore && statsAfter ? diffStats(statsBefore, statsAfter) : undefined;

  return {
    suite,
    scenario,
    datasetRows,
    workers,
    durability,
    ...(isolation ? { isolation } : {}),
    ops,
    ...(rowsProcessed !== undefined ? { rowsProcessed } : {}),
    seconds: Number(seconds.toFixed(4)),
    opsPerSec: Math.round(ops / seconds),
    ...(rowsProcessed !== undefined ? { rowsPerSec: Math.round(rowsProcessed / seconds) } : {}),
    ...(bytesProcessed !== undefined
      ? { mbPerSec: Number((bytesProcessed / (1024 * 1024) / seconds).toFixed(2)) }
      : {}),
    ...(res?.latency ? { latency: res.latency } : {}),
    resources,
    ...(engine ? { engine } : {}),
    ...(note ? { note } : {}),
  };
}

/** Format a compact single-line summary for console progress output. */
export function formatEntryLine(e: BenchEntry): string {
  const rate =
    e.rowsPerSec !== undefined
      ? `${e.rowsPerSec.toLocaleString("en-US").padStart(10)} rows/s`
      : `${e.opsPerSec.toLocaleString("en-US").padStart(10)} ops/s `;
  const lat = e.latency
    ? `p50=${e.latency.p50Ms.toFixed(2)}ms p99=${e.latency.p99Ms.toFixed(2)}ms`
    : `${e.seconds.toFixed(2)}s`;
  const mb = e.mbPerSec !== undefined ? `  ${e.mbPerSec.toFixed(1)} MB/s` : "";
  const extra = e.note ? `  (${e.note})` : "";
  return `[${e.suite}] ${e.scenario.padEnd(46)} w=${String(e.workers).padStart(2)} ${e.durability.padEnd(5)} ${rate}  ${lat}${mb}${extra}`;
}
