// Shared benchmark types and scale configurations for the large-scale WaveDB benchmark suite.

export type ScaleTier = "quick" | "medium" | "large";

export interface ScaleConfig {
  tier: ScaleTier;
  users: number;
  products: number;
  orders: number;
  itemsPerOrder: number;
  events: number;
  opsScale: number;
  syncOps: number;
  churnRounds: number;
  churnSlice: number;
}

export const SCALES: Record<ScaleTier, ScaleConfig> = {
  quick: {
    tier: "quick",
    users: 5_000,
    products: 1_000,
    orders: 50_000,
    itemsPerOrder: 2,
    events: 25_000,
    opsScale: 0.15,
    syncOps: 1_000,
    churnRounds: 2,
    churnSlice: 10_000,
  },
  medium: {
    tier: "medium",
    users: 25_000,
    products: 5_000,
    orders: 250_000,
    itemsPerOrder: 2,
    events: 100_000,
    opsScale: 1.0,
    syncOps: 3_000,
    churnRounds: 3,
    churnSlice: 50_000,
  },
  large: {
    tier: "large",
    users: 100_000,
    products: 20_000,
    orders: 1_000_000,
    itemsPerOrder: 2,
    events: 500_000,
    opsScale: 2.0,
    syncOps: 5_000,
    churnRounds: 3,
    churnSlice: 200_000,
  },
};

export function getScaleConfig(tier: ScaleTier, ordersOverride?: number): ScaleConfig {
  const base = SCALES[tier];
  if (ordersOverride === undefined || !Number.isFinite(ordersOverride) || ordersOverride <= 0) {
    return { ...base };
  }
  const orders = Math.max(1_000, Math.floor(ordersOverride));
  const ratio = orders / base.orders;
  return {
    ...base,
    orders,
    users: Math.max(100, Math.round(base.users * ratio)),
    products: Math.max(100, Math.round(base.products * ratio)),
    events: Math.max(500, Math.round(base.events * ratio)),
    churnSlice: Math.max(500, Math.min(orders, Math.round(base.churnSlice * ratio))),
  };
}

export function scaleOps(baseOps: number, scale: ScaleConfig, minOps = 100): number {
  return Math.max(minOps, Math.round(baseOps * scale.opsScale));
}

export interface LatencyStats {
  count: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  p999Ms: number;
  maxMs: number;
}

export interface ResourceStats {
  rssBeforeMB: number;
  rssPeakMB: number;
  rssAfterMB: number;
  diskBytes: number;
  dirBytes: number;
  bytesPerRow?: number;
}

export interface EngineDelta {
  commits: number;
  conflicts: number;
  rollbacks: number;
  fsyncs: number;
  commitsPerFsync?: number;
}

export interface BenchEntry {
  suite: string;
  scenario: string;
  datasetRows: number;
  workers: number;
  durability: "sync" | "async";
  isolation?: "snapshot" | "serializable";
  ops: number;
  rowsProcessed?: number;
  seconds: number;
  opsPerSec: number;
  rowsPerSec?: number;
  mbPerSec?: number;
  latency?: LatencyStats;
  resources?: ResourceStats;
  engine?: EngineDelta;
  note?: string;
}

export interface BenchContext {
  scale: ScaleConfig;
  durability: "sync" | "async";
  keepDb: boolean;
  baseDir: string;
  record: (entry: BenchEntry) => void;
  log: (msg: string) => void;
}

export type SuiteFn = (ctx: BenchContext) => Promise<void>;

export interface MachineInfo {
  cpu: string;
  cores: number;
  platform: string;
  memoryGiB: number;
  runtime: string;
  gitSha: string;
  gitDirty: boolean;
  timestamp: string;
}

export interface BenchReport {
  machine: MachineInfo;
  scale: ScaleConfig;
  durability: "sync" | "async";
  suites: string[];
  totalSeconds: number;
  entries: BenchEntry[];
}
