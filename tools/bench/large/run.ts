// CLI orchestrator for WaveDB large-scale TypeScript benchmarks.
//
// Usage:
//   bun tools/bench/large/run.ts [--scale quick|medium|large] [--rows <N>]
//                                [--suite all|ingest,queries,oltp]
//                                [--durability async|sync] [--out <dir>] [--keep-db]

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { formatEntryLine } from "./harness.ts";
import { collectMachineInfo, fmtInt, writeReportFiles } from "./report.ts";
import { runIngestSuite } from "./suites/ingest.ts";
import { runOltpSuite } from "./suites/oltp.ts";
import { runQueriesSuite } from "./suites/queries.ts";
import {
  getScaleConfig,
  type BenchContext,
  type BenchEntry,
  type BenchReport,
  type ScaleTier,
  type SuiteFn,
} from "./types.ts";

const ALL_SUITES = ["ingest", "queries", "oltp"] as const;
type SuiteName = (typeof ALL_SUITES)[number];

const SUITE_REGISTRY: Record<SuiteName, SuiteFn> = {
  ingest: runIngestSuite,
  queries: runQueriesSuite,
  oltp: runOltpSuite,
};

interface CliOptions {
  scale: ScaleTier;
  rows?: number;
  suites: SuiteName[];
  durability: "sync" | "async";
  outDir: string;
  keepDb: boolean;
}

function printUsage(): void {
  console.log(`WaveDB Large-Scale Benchmark Runner

Usage:
  bun tools/bench/large/run.ts [options]

Options:
  --scale quick|medium|large     Scale preset (default: medium)
  --rows <N>                     Override orders count and proportionally scale other tables
  --suite all|ingest,queries,oltp  Comma-separated suites to run (default: all)
  --durability async|sync        Default durability mode for suites (default: async)
  --out <dir>                    Output directory for JSON + Markdown reports (default: tools/bench/large)
  --keep-db                      Keep temporary benchmark databases on disk after exit
  -h, --help                     Show this help message`);
}

function parseArgs(argv: string[]): CliOptions {
  let scale: ScaleTier = "medium";
  let rows: number | undefined;
  let suites: SuiteName[] = [...ALL_SUITES];
  let durability: "sync" | "async" = "async";
  let outDir = process.argv[1] ? dirname(resolve(process.argv[1])) : resolve("tools/bench/large");
  let keepDb = false;

  const nextVal = (i: number, flag: string): string => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (raw === "-h" || raw === "--help") {
      printUsage();
      process.exit(0);
    }
    if (raw === "--keep-db") {
      keepDb = true;
      continue;
    }

    let flag = raw;
    let inlineVal: string | undefined;
    const eqIdx = raw.indexOf("=");
    if (eqIdx !== -1) {
      flag = raw.slice(0, eqIdx);
      inlineVal = raw.slice(eqIdx + 1);
    }
    const readValue = () => (inlineVal !== undefined ? inlineVal : nextVal(++i, flag));

    switch (flag) {
      case "--scale": {
        const v = readValue();
        if (v !== "quick" && v !== "medium" && v !== "large") {
          throw new Error(`Invalid --scale "${v}". Expected quick | medium | large.`);
        }
        scale = v;
        break;
      }
      case "--rows": {
        const v = Number(readValue());
        if (!Number.isFinite(v) || v <= 0) {
          throw new Error(`Invalid --rows value. Expected a positive integer.`);
        }
        rows = Math.floor(v);
        break;
      }
      case "--suite": {
        const v = readValue().trim();
        if (v === "all") {
          suites = [...ALL_SUITES];
        } else {
          const picked = v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (picked.length === 0) {
            throw new Error(`--suite must specify "all" or one or more of: ${ALL_SUITES.join(", ")}`);
          }
          const unique: SuiteName[] = [];
          for (const s of picked) {
            if (!(s in SUITE_REGISTRY)) {
              throw new Error(`Unknown suite "${s}". Valid suites: ${ALL_SUITES.join(", ")}`);
            }
            if (!unique.includes(s as SuiteName)) unique.push(s as SuiteName);
          }
          suites = unique;
        }
        break;
      }
      case "--durability": {
        const v = readValue();
        if (v !== "async" && v !== "sync") {
          throw new Error(`Invalid --durability "${v}". Expected async | sync.`);
        }
        durability = v;
        break;
      }
      case "--out": {
        outDir = resolve(readValue());
        break;
      }
      default:
        throw new Error(`Unknown argument: ${raw}`);
    }
  }

  return { scale, rows, suites, durability, outDir, keepDb };
}

async function main(): Promise<void> {
  const cli = parseArgs(process.argv.slice(2));
  const scaleConfig = getScaleConfig(cli.scale, cli.rows);
  const machine = collectMachineInfo();

  const baseDir = mkdtempSync(join(os.tmpdir(), `wave-bench-large-${scaleConfig.tier}-`));
  let cleaned = false;
  const cleanupBaseDir = () => {
    if (cleaned || cli.keepDb) return;
    cleaned = true;
    try {
      rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  };

  const onSigInt = () => {
    console.error("\nInterrupted (SIGINT) — cleaning up temporary benchmark databases...");
    cleanupBaseDir();
    process.exit(130);
  };
  const onSigTerm = () => {
    console.error("\nTerminated (SIGTERM) — cleaning up temporary benchmark databases...");
    cleanupBaseDir();
    process.exit(143);
  };

  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);
  process.on("exit", cleanupBaseDir);

  const totalRelationalRows =
    scaleConfig.users +
    scaleConfig.products +
    scaleConfig.orders +
    scaleConfig.orders * scaleConfig.itemsPerOrder +
    scaleConfig.events;

  console.log(
    `WaveDB Large-Scale Benchmark [${scaleConfig.tier}] — ${machine.cpu} x${machine.cores}, ${machine.platform}, ${machine.memoryGiB} GiB, ${machine.runtime}, git ${machine.gitSha}${machine.gitDirty ? "*" : ""}`,
  );
  console.log(
    `Dataset: users=${fmtInt(scaleConfig.users)}, products=${fmtInt(scaleConfig.products)}, orders=${fmtInt(scaleConfig.orders)}, order_items=${fmtInt(scaleConfig.orders * scaleConfig.itemsPerOrder)}, events=${fmtInt(scaleConfig.events)} (total ${fmtInt(totalRelationalRows)} rows)`,
  );
  console.log(
    `Suites: ${cli.suites.join(", ")} | Durability: ${cli.durability} | TempDir: ${baseDir}${cli.keepDb ? " (kept)" : ""}\n`,
  );

  const entries: BenchEntry[] = [];
  const ctx: BenchContext = {
    scale: scaleConfig,
    durability: cli.durability,
    keepDb: cli.keepDb,
    baseDir,
    record: (entry: BenchEntry) => {
      entries.push(entry);
      console.log(formatEntryLine(entry));
    },
    log: (msg: string) => {
      console.log(`  ${msg}`);
    },
  };

  const runStart = performance.now();
  try {
    for (const suiteName of cli.suites) {
      console.log(`\n=== Running suite: ${suiteName} ===`);
      const suiteStart = performance.now();
      await SUITE_REGISTRY[suiteName](ctx);
      const suiteSec = (performance.now() - suiteStart) / 1000;
      console.log(`=== Finished suite: ${suiteName} in ${suiteSec.toFixed(2)}s ===`);
    }

    const totalSeconds = Number(((performance.now() - runStart) / 1000).toFixed(3));
    const report: BenchReport = {
      machine,
      scale: scaleConfig,
      durability: cli.durability,
      suites: cli.suites,
      totalSeconds,
      entries,
    };

    const { jsonPath, mdPath } = writeReportFiles(report, cli.outDir);
    console.log(`\nCompleted ${entries.length} scenarios in ${totalSeconds.toFixed(2)}s.`);
    console.log(`JSON report:     ${jsonPath}`);
    console.log(`Markdown report: ${mdPath}`);
    if (cli.keepDb) {
      console.log(`Kept DB dir:     ${baseDir}`);
    }
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    cleanupBaseDir();
  }
}

main().catch((err) => {
  console.error("\nBenchmark failed:", err);
  process.exit(1);
});
