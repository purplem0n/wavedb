// Markdown + JSON report generation for WaveDB large-scale benchmarks.

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import type { BenchEntry, BenchReport, MachineInfo } from "./types.ts";

function runGit(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function collectMachineInfo(): MachineInfo {
  const cpu = os.cpus()[0]?.model?.trim() || "unknown";
  const cores = os.cpus().length;
  const platform = `${os.platform()}-${os.arch()}`;
  const memoryGiB = Number((os.totalmem() / 2 ** 30).toFixed(1));
  const runtime = typeof Bun !== "undefined" ? `Bun ${Bun.version}` : `Node ${process.version}`;
  const gitSha = runGit("git rev-parse --short HEAD") || "unknown";
  const gitDirty = runGit("git status --porcelain").length > 0;
  return {
    cpu,
    cores,
    platform,
    memoryGiB,
    runtime,
    gitSha,
    gitDirty,
    timestamp: new Date().toISOString(),
  };
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let idx = 0;
  let v = bytes;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[idx]}`;
}

function fmtMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "–";
  if (ms < 1) return ms.toFixed(3);
  if (ms < 100) return ms.toFixed(2);
  return ms.toFixed(1);
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function formatRate(e: BenchEntry): string {
  const parts: string[] = [];
  if (e.rowsPerSec !== undefined && e.rowsPerSec > 0) {
    parts.push(`${fmtInt(e.rowsPerSec)} rows/s`);
  } else {
    parts.push(`${fmtInt(e.opsPerSec)} ops/s`);
  }
  if (e.mbPerSec !== undefined && e.mbPerSec > 0) {
    parts.push(`${e.mbPerSec.toFixed(1)} MB/s`);
  }
  return parts.join(" · ");
}

function formatDisk(e: BenchEntry): string {
  if (!e.resources) return "–";
  const bytes = e.resources.dirBytes || e.resources.diskBytes;
  if (!bytes) return "–";
  const base = fmtBytes(bytes);
  if (e.resources.bytesPerRow !== undefined && e.resources.bytesPerRow > 0) {
    return `${base} (${e.resources.bytesPerRow.toFixed(0)} B/r)`;
  }
  return base;
}

function formatEngineAndNote(e: BenchEntry): string {
  const parts: string[] = [];
  if (e.isolation) parts.push(e.isolation);
  if (e.engine) {
    if (e.engine.commitsPerFsync !== undefined) {
      parts.push(`${e.engine.commitsPerFsync.toFixed(1)} c/fsync`);
    }
    if (e.engine.conflicts > 0) {
      parts.push(`${fmtInt(e.engine.conflicts)} conflicts`);
    }
  }
  if (e.note) parts.push(e.note);
  return parts.length ? escapeCell(parts.join("; ")) : "–";
}

function findBest(
  entries: BenchEntry[],
  pred: (e: BenchEntry) => boolean,
  metric: (e: BenchEntry) => number,
): BenchEntry | undefined {
  let best: BenchEntry | undefined;
  let bestVal = -Infinity;
  for (const e of entries) {
    if (!pred(e)) continue;
    const v = metric(e);
    if (v > bestVal) {
      bestVal = v;
      best = e;
    }
  }
  return best;
}

function computeKeyRatios(entries: BenchEntry[]): string[] {
  const lines: string[] = [];

  // 1. Peak bulk ingest throughput
  const bestIngest = findBest(
    entries,
    (e) => e.suite === "ingest" && e.rowsPerSec !== undefined && /batch/i.test(e.scenario),
    (e) => e.rowsPerSec ?? 0,
  );
  if (bestIngest && bestIngest.rowsPerSec) {
    const bpr = bestIngest.resources?.bytesPerRow
      ? `, ${bestIngest.resources.bytesPerRow.toFixed(0)} B/row on disk`
      : "";
    lines.push(
      `- **Peak bulk ingest**: **${fmtInt(bestIngest.rowsPerSec)} rows/s** (${bestIngest.scenario}${bpr})`,
    );
  }

  // 2. Index write-amplification (0-index vs full-index)
  const zeroIdx = entries.find(
    (e) => e.suite === "ingest" && /0.*(index|idx)|no.*(index|idx)/i.test(e.scenario) && e.rowsPerSec,
  );
  const fullIdx = entries.find(
    (e) => e.suite === "ingest" && /5.*(index|idx)|full.*(index|idx)/i.test(e.scenario) && e.rowsPerSec,
  );
  if (zeroIdx?.rowsPerSec && fullIdx?.rowsPerSec) {
    const slowFactor = zeroIdx.rowsPerSec / fullIdx.rowsPerSec;
    const diskFactor =
      zeroIdx.resources?.dirBytes && fullIdx.resources?.dirBytes
        ? `, disk amp **${(fullIdx.resources.dirBytes / zeroIdx.resources.dirBytes).toFixed(2)}×**`
        : "";
    lines.push(
      `- **Index write amplification (0 → 5 indexes)**: **${slowFactor.toFixed(2)}×** slower ingest (${fmtInt(zeroIdx.rowsPerSec)} → ${fmtInt(fullIdx.rowsPerSec)} rows/s${diskFactor})`,
    );
  }

  // 3. Point lookup Uniform vs Zipfian
  const pkUniform = findBest(
    entries,
    (e) => e.suite === "queries" && /pk/i.test(e.scenario) && /uniform/i.test(e.scenario),
    (e) => e.opsPerSec,
  );
  const pkZipf = findBest(
    entries,
    (e) => e.suite === "queries" && /pk/i.test(e.scenario) && /zipf/i.test(e.scenario),
    (e) => e.opsPerSec,
  );
  if (pkUniform && pkZipf) {
    const ratio = pkZipf.opsPerSec / Math.max(1, pkUniform.opsPerSec);
    lines.push(
      `- **PK lookup Zipfian vs Uniform**: **${ratio.toFixed(2)}×** (${fmtInt(pkZipf.opsPerSec)} vs ${fmtInt(pkUniform.opsPerSec)} ops/s; p99 ${fmtMs(pkZipf.latency?.p99Ms)} ms vs ${fmtMs(pkUniform.latency?.p99Ms)} ms)`,
    );
  }

  // 4. Keyset vs Deep OFFSET pagination
  const keyset = entries.find(
    (e) => e.suite === "queries" && /keyset/i.test(e.scenario),
  );
  const deepOffset = entries.find(
    (e) => e.suite === "queries" && /offset/i.test(e.scenario),
  );
  if (keyset && deepOffset) {
    const speedup = keyset.opsPerSec / Math.max(1, deepOffset.opsPerSec);
    lines.push(
      `- **Keyset vs Deep OFFSET pagination**: **${speedup.toFixed(1)}×** faster (${fmtInt(keyset.opsPerSec)} vs ${fmtInt(deepOffset.opsPerSec)} ops/s; p50 ${fmtMs(keyset.latency?.p50Ms)} ms vs ${fmtMs(deepOffset.latency?.p50Ms)} ms)`,
    );
  }

  // 5. Async disjoint write concurrency scaling
  const asyncDisjoint = entries.filter(
    (e) =>
      e.suite === "oltp" &&
      e.durability === "async" &&
      /disjoint/i.test(e.scenario),
  );
  const asyncW1 = asyncDisjoint.find((e) => e.workers === 1);
  const asyncBest = findBest(asyncDisjoint, () => true, (e) => e.opsPerSec);
  if (asyncW1 && asyncBest && asyncBest.workers > 1) {
    lines.push(
      `- **Async disjoint write scaling**: **${(asyncBest.opsPerSec / Math.max(1, asyncW1.opsPerSec)).toFixed(2)}×** from w=1 (${fmtInt(asyncW1.opsPerSec)} ops/s) to w=${asyncBest.workers} (${fmtInt(asyncBest.opsPerSec)} ops/s)`,
    );
  }

  // 6. Sync group commit scaling
  const syncDisjoint = entries.filter(
    (e) =>
      e.suite === "oltp" &&
      e.durability === "sync" &&
      /disjoint/i.test(e.scenario),
  );
  const syncW1 = syncDisjoint.find((e) => e.workers === 1);
  const syncBest = findBest(syncDisjoint, () => true, (e) => e.opsPerSec);
  if (syncW1 && syncBest && syncBest.workers > 1) {
    const cpf = syncBest.engine?.commitsPerFsync
      ? `, ${syncBest.engine.commitsPerFsync.toFixed(1)} commits/fsync`
      : "";
    lines.push(
      `- **Sync group-commit scaling**: **${(syncBest.opsPerSec / Math.max(1, syncW1.opsPerSec)).toFixed(1)}×** from w=1 (${fmtInt(syncW1.opsPerSec)} ops/s) to w=${syncBest.workers} (${fmtInt(syncBest.opsPerSec)} ops/s${cpf})`,
    );
  }

  // 7. Isolation overhead (serializable vs snapshot)
  const isoSnap = entries.find(
    (e) => e.suite === "oltp" && e.isolation === "snapshot" && /isolation/i.test(e.scenario),
  );
  const isoSer = entries.find(
    (e) => e.suite === "oltp" && e.isolation === "serializable" && /isolation/i.test(e.scenario),
  );
  if (isoSnap && isoSer) {
    const ratio = isoSer.opsPerSec / Math.max(1, isoSnap.opsPerSec);
    lines.push(
      `- **Serializable vs Snapshot throughput**: **${(ratio * 100).toFixed(1)}%** (${fmtInt(isoSer.opsPerSec)} vs ${fmtInt(isoSnap.opsPerSec)} ops/s; conflicts ${fmtInt(isoSer.engine?.conflicts ?? 0)} vs ${fmtInt(isoSnap.engine?.conflicts ?? 0)})`,
    );
  }

  // 8. Hot-key contention: atomic inc vs tx RMW
  const hotRmw = findBest(
    entries,
    (e) => e.suite === "oltp" && /hot|contention/i.test(e.scenario) && /rmw|tx/i.test(e.scenario) && e.workers > 1,
    (e) => e.workers,
  );
  const hotInc = findBest(
    entries,
    (e) => e.suite === "oltp" && /hot|contention/i.test(e.scenario) && /atomic|inc/i.test(e.scenario) && e.workers > 1,
    (e) => e.workers,
  );
  if (hotRmw && hotInc) {
    lines.push(
      `- **Hot-key atomic \`inc(1)\` vs \`db.tx\` RMW (w=${hotInc.workers})**: **${(hotInc.opsPerSec / Math.max(1, hotRmw.opsPerSec)).toFixed(1)}×** faster (${fmtInt(hotInc.opsPerSec)} vs ${fmtInt(hotRmw.opsPerSec)} ops/s)`,
    );
  }

  // 9. MVCC churn -> vacuum -> compact lifecycle
  const mvccBefore = entries.find(
    (e) => e.suite === "oltp" && /mvcc_before_point/i.test(e.scenario),
  );
  const mvccDuring = entries.find(
    (e) => e.suite === "oltp" && /mvcc_during_point/i.test(e.scenario),
  );
  const mvccAfter = entries.find(
    (e) => e.suite === "oltp" && /mvcc_after_point/i.test(e.scenario),
  );
  if (mvccBefore && mvccDuring && mvccAfter) {
    lines.push(
      `- **MVCC point-lookup p99 (before → during churn → after vacuum+compact)**: **${fmtMs(mvccBefore.latency?.p99Ms)} ms → ${fmtMs(mvccDuring.latency?.p99Ms)} ms → ${fmtMs(mvccAfter.latency?.p99Ms)} ms**`,
    );
  }

  // 10. HTTP remote vs embedded
  const httpPt = findBest(
    entries,
    (e) => e.suite === "oltp" && /http|remote/i.test(e.scenario) && /point|lookup/i.test(e.scenario),
    (e) => e.opsPerSec,
  );
  const embPt = findBest(
    entries,
    (e) => e.suite === "oltp" && /embedded/i.test(e.scenario) && /point|lookup/i.test(e.scenario),
    (e) => e.opsPerSec,
  );
  if (httpPt && embPt) {
    lines.push(
      `- **HTTP (\`serve()\`+\`connect()\`) vs Embedded point lookup**: **${fmtInt(httpPt.opsPerSec)}** vs **${fmtInt(embPt.opsPerSec)} ops/s** (p50 ${fmtMs(httpPt.latency?.p50Ms)} ms vs ${fmtMs(embPt.latency?.p50Ms)} ms)`,
    );
  }

  return lines;
}

export function renderMarkdownReport(report: BenchReport): string {
  const { machine, scale, durability, suites, totalSeconds, entries } = report;
  const orderItemsCount = scale.orders * scale.itemsPerOrder;
  const totalRelationalRows =
    scale.users + scale.products + scale.orders + orderItemsCount + scale.events;

  const out: string[] = [];
  out.push(`# WaveDB Large-Scale Benchmark Report (\`${scale.tier}\`)`);
  out.push("");

  // Machine & run metadata
  out.push("## Environment & Run Metadata");
  out.push("");
  out.push("| Property | Value |");
  out.push("|---|---|");
  out.push(`| CPU | ${escapeCell(machine.cpu)} (${machine.cores} cores) |`);
  out.push(`| Platform | \`${machine.platform}\` |`);
  out.push(`| Memory | ${machine.memoryGiB} GiB |`);
  out.push(`| Runtime | ${escapeCell(machine.runtime)} |`);
  out.push(`| Git Commit | \`${machine.gitSha}\`${machine.gitDirty ? " (dirty)" : ""} |`);
  out.push(`| Timestamp | \`${machine.timestamp}\` |`);
  out.push(`| Default Durability | \`${durability}\` |`);
  out.push(`| Suites Run | ${suites.map((s) => `\`${s}\``).join(", ")} |`);
  out.push(`| Total Wall Time | ${totalSeconds.toFixed(2)} s |`);
  out.push("");

  // Scale summary
  out.push("## Dataset Scale Summary");
  out.push("");
  out.push("| Table / Parameter | Count |");
  out.push("|---|---:|");
  out.push(`| Tier | \`${scale.tier}\` |`);
  out.push(`| \`users\` | ${fmtInt(scale.users)} |`);
  out.push(`| \`products\` | ${fmtInt(scale.products)} |`);
  out.push(`| \`orders\` | ${fmtInt(scale.orders)} |`);
  out.push(`| \`order_items\` (${scale.itemsPerOrder}/order) | ${fmtInt(orderItemsCount)} |`);
  out.push(`| \`events\` | ${fmtInt(scale.events)} |`);
  out.push(`| **Total 5-Table Rows** | **${fmtInt(totalRelationalRows)}** |`);
  out.push(`| Op Scale / Sync Ops | ${scale.opsScale}× / ${fmtInt(scale.syncOps)} |`);
  out.push(`| MVCC Churn | ${scale.churnRounds} rounds × ${fmtInt(scale.churnSlice)} rows |`);
  out.push("");

  // Key ratios
  const ratios = computeKeyRatios(entries);
  if (ratios.length > 0) {
    out.push("## Key Ratios & Highlights");
    out.push("");
    for (const r of ratios) out.push(r);
    out.push("");
  }

  // Group entries by suite preserving appearance order
  const suiteOrder: string[] = [];
  const bySuite = new Map<string, BenchEntry[]>();
  for (const e of entries) {
    let list = bySuite.get(e.suite);
    if (!list) {
      list = [];
      bySuite.set(e.suite, list);
      suiteOrder.push(e.suite);
    }
    list.push(e);
  }

  const suiteTitles: Record<string, string> = {
    ingest: "Ingest, Index Amplification, Upserts, Backfill & Cold Reopen",
    queries: "Indexed Queries, Pagination, JOINs, API Layers & Aggregations",
    oltp: "Concurrent OLTP, YCSB Workloads, Contention, MVCC Lifecycle & HTTP",
  };

  for (const suiteName of suiteOrder) {
    const list = bySuite.get(suiteName)!;
    const title = suiteTitles[suiteName] ?? suiteName;
    out.push(`## Suite: \`${suiteName}\` — ${title}`);
    out.push("");
    out.push(
      "| Scenario | Dataset | W | Dur | Throughput | Time | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | Peak RSS | Disk | Engine / Notes |",
    );
    out.push("|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|");
    for (const e of list) {
      const rss = e.resources ? `${e.resources.rssPeakMB.toFixed(0)} MiB` : "–";
      out.push(
        `| ${escapeCell(e.scenario)} | ${fmtInt(e.datasetRows)} | ${e.workers} | ${e.durability} | ${formatRate(e)} | ${e.seconds.toFixed(2)}s | ${fmtMs(e.latency?.p50Ms)} | ${fmtMs(e.latency?.p95Ms)} | ${fmtMs(e.latency?.p99Ms)} | ${fmtMs(e.latency?.p999Ms)} | ${rss} | ${formatDisk(e)} | ${formatEngineAndNote(e)} |`,
      );
    }
    out.push("");
  }

  out.push("---");
  out.push(
    `_Generated by \`tools/bench/large/run.ts\` — reproduce with \`bun tools/bench/large/run.ts --scale ${scale.tier} --durability ${durability} --suite ${suites.join(",")}\`._`,
  );
  out.push("");

  return out.join("\n");
}

export function writeReportFiles(
  report: BenchReport,
  outDir: string,
): { jsonPath: string; mdPath: string } {
  mkdirSync(outDir, { recursive: true });
  const tier = report.scale.tier;
  const jsonPath = join(outDir, `results.${tier}.json`);
  const mdPath = join(outDir, `report.${tier}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, renderMarkdownReport(report), "utf8");
  return { jsonPath, mdPath };
}
