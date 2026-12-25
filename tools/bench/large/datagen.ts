// Deterministic data generators, O(1)-memory Zipfian sampler, and relational DB seeder.

import type { Database, InferInsert } from "../../../packages/wavedb/src/index.ts";
import {
  CATEGORIES,
  REGIONS,
  STATUSES,
  TIERS,
  events,
  orderItems,
  orders,
  products,
  users,
} from "./schema.ts";
import type { ScaleConfig } from "./types.ts";

/** Fixed base epoch (2023-11-14T22:13:20.000Z) for deterministic timestamp generation. */
export const BASE_TS_MS = 1_700_000_000_000;

export const EVENT_KINDS = ["page_view", "click", "add_to_cart", "checkout", "search"] as const;

/** Deterministic Mulberry32 PRNG returning a float in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generalized harmonic number H(n, theta) = sum_{i=1..n} 1 / i^theta in O(1) memory.
 * Uses exact summation up to M = 10,000 and Euler-Maclaurin tail integration above M.
 */
function zeta(n: number, theta: number): number {
  const m = Math.min(n, 10_000);
  let sum = 0;
  for (let i = 1; i <= m; i++) {
    sum += 1 / Math.pow(i, theta);
  }
  if (n > m) {
    const oneMinusTheta = 1 - theta;
    const integral = (Math.pow(n, oneMinusTheta) - Math.pow(m, oneMinusTheta)) / oneMinusTheta;
    const trap = 0.5 * (Math.pow(n, -theta) - Math.pow(m, -theta));
    const em2 = (theta / 12) * (Math.pow(m, -theta - 1) - Math.pow(n, -theta - 1));
    sum += integral + trap + em2;
  }
  return sum;
}

/**
 * O(1)-memory Gray et al. (1994) zeta-approximation Zipfian sampler.
 * Returns an integer in [0, n - 1] with rank 0 being the hottest key.
 */
export function createZipf(n: number, theta = 0.99, seed = 42): () => number {
  if (n <= 1) return () => 0;
  const rng = createRng(seed);
  if (theta <= 0) {
    return () => Math.floor(rng() * n);
  }
  // Avoid singularity at theta === 1.0 in Gray's closed-form exponent 1 / (1 - theta)
  const effectiveTheta = Math.abs(theta - 1.0) < 1e-6 ? 0.9999 : theta;
  const zetan = zeta(n, effectiveTheta);
  const zeta2 = 1 + Math.pow(0.5, effectiveTheta);
  const alpha = 1 / (1 - effectiveTheta);
  const eta = (1 - Math.pow(2 / n, 1 - effectiveTheta)) / (1 - zeta2 / zetan);

  return () => {
    const u = rng();
    const uz = u * zetan;
    if (uz < 1.0) return 0;
    if (uz < zeta2) return 1;
    const idx = Math.floor(n * Math.pow(eta * u - eta + 1, alpha));
    if (idx < 0) return 0;
    if (idx >= n) return n - 1;
    return idx;
  };
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

/** Deterministic ASCII text payload of exact byte length `bytes`. */
export function makeTextPayload(bytes: number, seed: number): string {
  if (bytes <= 0) return "";
  const prefix = `p${(seed >>> 0).toString(36)}:`;
  if (bytes <= prefix.length) return prefix.slice(0, bytes);
  const rng = createRng(seed ^ 0x9e3779b9);
  const blockLen = Math.min(256, bytes - prefix.length);
  let block = "";
  for (let i = 0; i < blockLen; i++) {
    block += ALPHABET[(rng() * ALPHABET.length) | 0]!;
  }
  const rem = bytes - prefix.length;
  if (rem <= blockLen) return prefix + block.slice(0, rem);
  const repeats = Math.ceil(rem / blockLen);
  return prefix + block.repeat(repeats).slice(0, rem);
}

/** Deterministic binary payload of exact length `bytes`. */
export function makeBlobPayload(bytes: number, seed: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, bytes));
  if (out.length === 0) return out;
  let s = (seed ^ 0x85ebca6b) >>> 0;
  // Fill 32-bit words when possible for speed, then trailing bytes
  const words = out.length >>> 2;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < words; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    view.setUint32(i << 2, s, true);
  }
  for (let i = words << 2; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

export function makeUserRow(id: number): InferInsert<typeof users> {
  const region = REGIONS[id % REGIONS.length]!;
  const tier = TIERS[id % TIERS.length]!;
  return {
    id,
    email: `user${id}@example.com`,
    name: `User ${id}`,
    region,
    tier,
    balance: 1000 + (id % 500) * 10,
    createdAt: new Date(BASE_TS_MS + id * 60_000),
    meta: {
      country: region,
      score: (id * 17) % 1000,
      flags: id % 5 === 0 ? ["vip", "verified"] : ["standard"],
    },
  };
}

export function makeProductRow(id: number): InferInsert<typeof products> {
  const category = CATEGORIES[id % CATEGORIES.length]!;
  return {
    id,
    sku: `SKU-${String(id).padStart(7, "0")}`,
    category,
    price: 10 + (id % 200) * 0.5,
    stock: 100_000 + (id % 1000),
    attributes: {
      weight: 100 + (id % 50) * 10,
      tags: [category, id % 2 === 0 ? "featured" : "regular"],
    },
  };
}

export function makeOrderRow(id: number, userCount: number): InferInsert<typeof orders> {
  return {
    id,
    userId: id % userCount,
    status: STATUSES[id % STATUSES.length]!,
    total: ((id % 1000) + 1) * 0.5,
    createdAt: new Date(BASE_TS_MS + id * 1_000),
    ref: `ORD-${String(id).padStart(9, "0")}`,
  };
}

export function makeOrderItemRow(
  id: number,
  orderId: number,
  productCount: number,
): InferInsert<typeof orderItems> {
  const productId = (orderId * 7 + id) % productCount;
  return {
    id,
    orderId,
    productId,
    qty: (id % 5) + 1,
    unitPrice: 10 + (productId % 200) * 0.5,
  };
}

export function makeEventRow(
  id: number,
  userCount: number,
  payloadBytes = 128,
): InferInsert<typeof events> {
  return {
    id,
    userId: id % userCount,
    kind: EVENT_KINDS[id % EVENT_KINDS.length]!,
    ts: new Date(BASE_TS_MS + id * 500),
    payload: makeTextPayload(payloadBytes, id),
  };
}

export interface SeedOptions {
  batchSize?: number;
  includeEvents?: boolean;
  eventPayloadBytes?: number;
  onProgress?: (label: string, done: number, total: number) => void;
}

export interface SeedResult {
  elapsedSec: number;
  totalRows: number;
  counts: {
    users: number;
    products: number;
    orders: number;
    orderItems: number;
    events: number;
  };
}

async function insertBatched<T>(
  db: Database<any>,
  tbl: any,
  total: number,
  batchSize: number,
  makeRow: (i: number) => T,
  label: string,
  onProgress?: (label: string, done: number, total: number) => void,
): Promise<void> {
  for (let off = 0; off < total; off += batchSize) {
    const len = Math.min(batchSize, total - off);
    const batch = new Array<T>(len);
    for (let k = 0; k < len; k++) {
      batch[k] = makeRow(off + k);
    }
    await db.tx(async (tx) => {
      await tx.insert(tbl).values(batch);
    });
    if (onProgress) {
      onProgress(label, off + len, total);
    }
  }
}

/**
 * Populate all 5 relational tables (users, products, orders, orderItems, and optionally events)
 * in bounded-memory transaction batches.
 */
export async function seedRelationalDb(
  db: Database<any>,
  scale: ScaleConfig,
  opts: SeedOptions = {},
): Promise<SeedResult> {
  const batchSize = Math.max(1, opts.batchSize ?? 2_000);
  const includeEvents = opts.includeEvents ?? true;
  const eventPayloadBytes = opts.eventPayloadBytes ?? 128;
  const onProgress = opts.onProgress;

  const t0 = performance.now();

  await insertBatched(
    db,
    users,
    scale.users,
    batchSize,
    (id) => makeUserRow(id),
    "users",
    onProgress,
  );

  await insertBatched(
    db,
    products,
    scale.products,
    batchSize,
    (id) => makeProductRow(id),
    "products",
    onProgress,
  );

  await insertBatched(
    db,
    orders,
    scale.orders,
    batchSize,
    (id) => makeOrderRow(id, scale.users),
    "orders",
    onProgress,
  );

  const totalOrderItems = scale.orders * scale.itemsPerOrder;
  await insertBatched(
    db,
    orderItems,
    totalOrderItems,
    batchSize,
    (id) => makeOrderItemRow(id, Math.floor(id / scale.itemsPerOrder), scale.products),
    "order_items",
    onProgress,
  );

  const eventCount = includeEvents ? scale.events : 0;
  if (eventCount > 0) {
    await insertBatched(
      db,
      events,
      eventCount,
      batchSize,
      (id) => makeEventRow(id, scale.users, eventPayloadBytes),
      "events",
      onProgress,
    );
  }

  const elapsedSec = Number(((performance.now() - t0) / 1000).toFixed(3));
  const counts = {
    users: scale.users,
    products: scale.products,
    orders: scale.orders,
    orderItems: totalOrderItems,
    events: eventCount,
  };
  const totalRows =
    counts.users + counts.products + counts.orders + counts.orderItems + counts.events;

  return { elapsedSec, totalRows, counts };
}
