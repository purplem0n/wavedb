import {
  and,
  connect,
  count,
  dec,
  desc,
  eq,
  gte,
  inc,
  lte,
  serve,
  sum,
  type Database,
} from "../../../../packages/wavedb/src/index.ts";
import {
  createRng,
  createZipf,
  makeOrderRow,
  seedRelationalDb,
} from "../datagen.ts";
import {
  computeLatency,
  diffStats,
  dirSizeBytes,
  openBenchDb,
  rssMB,
  runConcurrent,
  runTimedPhase,
} from "../harness.ts";
import {
  STATUSES,
  largeSchema,
  orderItems,
  orders,
  products,
  users,
} from "../schema.ts";
import type { BenchContext } from "../types.ts";

function isConflictError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err);
  return msg.includes("WAVE_CONFLICT") || msg.toLowerCase().includes("conflict");
}

async function retryOnConflict<T>(fn: () => PromiseLike<T>, maxRetries = 30): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (isConflictError(err) && attempt < maxRetries) continue;
      throw err;
    }
  }
  throw new Error("unreachable");
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`[oltp assertion failed] ${msg}`);
  }
}

export async function runOltpSuite(ctx: BenchContext): Promise<void> {
  const { scale } = ctx;
  ctx.log(`[oltp] starting suite (scale=${scale.tier}, orders=${scale.orders}, users=${scale.users})`);

  // ── 1. YCSB-style mixed workloads on a preloaded relational DB ──────────
  const ycsbDbHandle = await openBenchDb(ctx.baseDir, "oltp_ycsb", largeSchema, {
    durability: ctx.durability,
    queryLog: false,
  });
  try {
    const db = ycsbDbHandle.db;
    const seeded = await seedRelationalDb(db, scale, { includeEvents: false });
    const datasetRows = seeded.totalRows;
    ctx.log(
      `[oltp] seeded ycsb db: ${datasetRows} rows in ${seeded.elapsedSec.toFixed(2)}s`,
    );

    const userCount = scale.users;
    const productCount = scale.products;
    let nextOrderId = scale.orders;
    let nextOrderItemId = seeded.counts.orderItems;
    const baseOps = Math.max(200, Math.round(5_000 * scale.opsScale));

    // Workload A: 50% read / 50% update (Zipfian theta=0.99)
    for (const workers of [8, 32]) {
      const zipf = createZipf(userCount, 0.99, 1001 + workers);
      const rng = createRng(2001 + workers);
      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `ycsb_a_50r_50u_zipf_w${workers}`,
        db,
        datasetRows,
        workers,
        ops: baseOps,
        durability: ctx.durability,
        op: async (_opIdx) => {
          const uid = zipf();
          if (rng() < 0.5) {
            await db.select().from(users).where(eq(users.id, uid)).limit(1);
          } else {
            await retryOnConflict(() =>
              db
                .update(users)
                .set({ balance: inc(1) })
                .where(eq(users.id, uid)),
            );
          }
        },
        note: "Zipfian theta=0.99",
      });
      ctx.record(entry);
    }

    // Workload B: 95% read / 5% update (Zipfian theta=0.99)
    for (const workers of [8, 32]) {
      const zipf = createZipf(userCount, 0.99, 3001 + workers);
      const rng = createRng(4001 + workers);
      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `ycsb_b_95r_5u_zipf_w${workers}`,
        db,
        datasetRows,
        workers,
        ops: baseOps,
        durability: ctx.durability,
        op: async (_opIdx) => {
          const uid = zipf();
          if (rng() < 0.95) {
            await db.select().from(users).where(eq(users.id, uid)).limit(1);
          } else {
            await retryOnConflict(() =>
              db
                .update(users)
                .set({ balance: inc(1) })
                .where(eq(users.id, uid)),
            );
          }
        },
        note: "Zipfian theta=0.99",
      });
      ctx.record(entry);
    }

    // Workload C: 100% read (Zipfian vs Uniform)
    for (const dist of ["zipf", "uniform"] as const) {
      for (const workers of [8, 32]) {
        const zipf = createZipf(userCount, 0.99, 5001 + workers);
        const rng = createRng(6001 + workers);
        const entry = await runConcurrent({
          suite: "oltp",
          scenario: `ycsb_c_100r_${dist}_w${workers}`,
          db,
          datasetRows,
          workers,
          ops: baseOps,
          durability: ctx.durability,
          op: async (_opIdx) => {
            const uid = dist === "zipf" ? zipf() : Math.floor(rng() * userCount);
            await db.select().from(users).where(eq(users.id, uid)).limit(1);
          },
          note: dist === "zipf" ? "Zipfian theta=0.99" : "Uniform",
        });
        ctx.record(entry);
      }
    }

    // Workload D: Read-latest (5% append new orders / 95% read recent orders)
    for (const workers of [8, 32]) {
      const rng = createRng(7001 + workers);
      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `ycsb_d_read_latest_w${workers}`,
        db,
        datasetRows,
        workers,
        ops: Math.max(200, Math.round(baseOps * 0.6)),
        durability: ctx.durability,
        op: async (_opIdx) => {
          if (rng() < 0.05) {
            const oid = nextOrderId++;
            await db.insert(orders).values(makeOrderRow(oid, userCount));
          } else {
            await db
              .select()
              .from(orders)
              .orderBy(desc(orders.id))
              .limit(10);
          }
        },
        note: "5% append / 95% read recent",
      });
      ctx.record(entry);
    }

    // Workload F: Multi-table transactional order placement inside db.tx
    // Assert conservation of total user balance + exact order count!
    const [balBeforeRow] = await db
      .select({ total: sum(users.balance) })
      .from(users);
    const totalBalanceBefore = Number(balBeforeRow?.total ?? 0);
    const [orderCountBeforeRow] = await db
      .select({ c: count() })
      .from(orders);
    const orderCountBefore = Number(orderCountBeforeRow?.c ?? 0);

    const txOps = Math.max(100, Math.round(1_000 * scale.opsScale));
    const txWorkers = 8;
    const txZipf = createZipf(userCount, 0.99, 8001);
    const txRng = createRng(8002);
    let totalDebited = 0;
    let placedOrders = 0;
    let occRetries = 0;

    const wfEntry = await runConcurrent({
      suite: "oltp",
      scenario: `ycsb_f_order_placement_tx_w${txWorkers}`,
      db,
      datasetRows,
      workers: txWorkers,
      ops: txOps,
      durability: ctx.durability,
      op: async (_opIdx) => {
        const uid = txZipf();
        const pid = Math.floor(txRng() * productCount);
        const qty = 1 + Math.floor(txRng() * 3);
        const unitPrice = 10;
        const orderTotal = qty * unitPrice;

        for (let attempt = 0; attempt < 20; attempt++) {
          try {
            const oid = nextOrderId++;
            const oiid = nextOrderItemId++;
            await db.tx(async (tx) => {
              await tx
                .update(users)
                .set({ balance: dec(orderTotal) })
                .where(eq(users.id, uid));
              await tx
                .update(products)
                .set({ stock: dec(qty) })
                .where(eq(products.id, pid));
              await tx.insert(orders).values({
                id: oid,
                userId: uid,
                status: STATUSES[0],
                total: orderTotal,
                createdAt: new Date(),
                ref: `ORD-WF-${oid}`,
              });
              await tx.insert(orderItems).values({
                id: oiid,
                orderId: oid,
                productId: pid,
                qty,
                unitPrice,
              });
            });
            totalDebited += orderTotal;
            placedOrders += 1;
            return;
          } catch (err) {
            if (isConflictError(err) && attempt < 19) {
              occRetries += 1;
              continue;
            }
            throw err;
          }
        }
      },
      note: `OCC retries=${occRetries}`,
    });
    ctx.record({ ...wfEntry, note: `OCC retries=${occRetries}` });

    const [balAfterRow] = await db
      .select({ total: sum(users.balance) })
      .from(users);
    const totalBalanceAfter = Number(balAfterRow?.total ?? 0);
    const [orderCountAfterRow] = await db
      .select({ c: count() })
      .from(orders);
    const orderCountAfter = Number(orderCountAfterRow?.c ?? 0);

    assert(
      orderCountAfter === orderCountBefore + placedOrders,
      `order count mismatch: expected ${orderCountBefore + placedOrders}, got ${orderCountAfter}`,
    );
    assert(
      Math.abs(totalBalanceBefore - totalDebited - totalBalanceAfter) < 1e-3,
      `balance conservation failed: before=${totalBalanceBefore}, debited=${totalDebited}, after=${totalBalanceAfter}`,
    );
    ctx.log(
      `[oltp] workload F verified: +${placedOrders} orders, balance conserved (diff=${Math.abs(totalBalanceBefore - totalDebited - totalBalanceAfter).toExponential(2)})`,
    );
  } finally {
    if (!ctx.keepDb) await ycsbDbHandle.closeAndRemove();
    else await ycsbDbHandle.closeOnly();
  }

  // ── 2. Concurrency & Durability Scaling (disjoint single-row writes) ────
  const asyncOps = Math.max(400, Math.round(4_000 * scale.opsScale));
  for (const workers of [1, 4, 8, 16, 32]) {
    const h = await openBenchDb(ctx.baseDir, `oltp_conc_async_w${workers}`, largeSchema, {
      durability: "async",
      queryLog: false,
    });
    try {
      const db = h.db;
      const seedRows = Math.max(workers * 16, 1_000);
      await db.insert(users).values(
        Array.from({ length: seedRows }, (_, i) => ({
          id: i + 1,
          email: `u${i + 1}@bench.local`,
          name: `User ${i + 1}`,
          region: "us-east",
          tier: "free",
          balance: 1000,
          createdAt: new Date(),
          meta: { country: "US", score: 0, flags: [] },
        })),
      );

      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `disjoint_writes_async_w${workers}`,
        db,
        datasetRows: seedRows,
        workers,
        ops: asyncOps,
        durability: "async",
        op: async (opIdx) => {
          const uid = (opIdx % seedRows) + 1;
          await db.update(users).set({ balance: inc(1) }).where(eq(users.id, uid));
        },
        note: "disjoint PK updates",
      });
      assert(
        (entry.engine?.conflicts ?? 0) === 0,
        `expected 0 conflicts on disjoint async w=${workers}, got ${entry.engine?.conflicts}`,
      );
      ctx.record(entry);
    } finally {
      if (!ctx.keepDb) await h.closeAndRemove();
      else await h.closeOnly();
    }
  }

  for (const workers of [1, 8, 32, 64]) {
    const h = await openBenchDb(ctx.baseDir, `oltp_conc_sync_w${workers}`, largeSchema, {
      durability: "sync",
      queryLog: false,
    });
    try {
      const db = h.db;
      const seedRows = Math.max(workers * 16, 1_000);
      await db.insert(users).values(
        Array.from({ length: seedRows }, (_, i) => ({
          id: i + 1,
          email: `u${i + 1}@bench.local`,
          name: `User ${i + 1}`,
          region: "us-east",
          tier: "free",
          balance: 1000,
          createdAt: new Date(),
          meta: { country: "US", score: 0, flags: [] },
        })),
      );

      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `disjoint_writes_sync_w${workers}`,
        db,
        datasetRows: seedRows,
        workers,
        ops: scale.syncOps,
        durability: "sync",
        op: async (opIdx) => {
          const uid = (opIdx % seedRows) + 1;
          await db.update(users).set({ balance: inc(1) }).where(eq(users.id, uid));
        },
        note: "group commit sync",
      });
      assert(
        (entry.engine?.conflicts ?? 0) === 0,
        `expected 0 conflicts on disjoint sync w=${workers}, got ${entry.engine?.conflicts}`,
      );
      ctx.record(entry);
    } finally {
      if (!ctx.keepDb) await h.closeAndRemove();
      else await h.closeOnly();
    }
  }

  // ── 3. Isolation Level Overhead (snapshot vs serializable) ──────────────
  const isoHandle = await openBenchDb(ctx.baseDir, "oltp_isolation", largeSchema, {
    durability: ctx.durability,
    queryLog: false,
  });
  try {
    const db = isoHandle.db;
    const seeded = await seedRelationalDb(
      db,
      { ...scale, orders: Math.min(scale.orders, 50_000), events: 0 },
      { includeEvents: false },
    );
    const isoOps = Math.max(200, Math.round(1_500 * scale.opsScale));

    for (const isolation of ["snapshot", "serializable"] as const) {
      const zipf = createZipf(scale.users, 0.99, isolation === "snapshot" ? 9001 : 9002);
      const entry = await runConcurrent({
        suite: "oltp",
        scenario: `isolation_${isolation}_w8`,
        db,
        datasetRows: seeded.totalRows,
        workers: 8,
        ops: isoOps,
        durability: ctx.durability,
        isolation,
        op: async (_opIdx) => {
          const uid = zipf();
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              await db.tx(
                async (tx) => {
                  const rows = await tx
                    .select({ balance: users.balance })
                    .from(users)
                    .where(eq(users.id, uid))
                    .limit(1);
                  const cur = Number(rows[0]?.balance ?? 0);
                  await tx
                    .update(users)
                    .set({ balance: cur + 1 })
                    .where(eq(users.id, uid));
                },
                { isolation },
              );
              return;
            } catch (err) {
              if (isConflictError(err) && attempt < 4) continue;
              if (isConflictError(err)) return;
              throw err;
            }
          }
        },
        note: `isolation=${isolation}`,
      });
      ctx.record(entry);
    }
  } finally {
    if (!ctx.keepDb) await isoHandle.closeAndRemove();
    else await isoHandle.closeOnly();
  }

  // ── 4. Hot-Key Contention (db.tx RMW vs atomic inc(1) on Int column) ────
  for (const mode of ["tx_rmw", "atomic_inc"] as const) {
    for (const workers of [1, 8, 16]) {
      const h = await openBenchDb(ctx.baseDir, `oltp_hotkey_${mode}_w${workers}`, largeSchema, {
        durability: ctx.durability,
        queryLog: false,
      });
      try {
        const db = h.db;
        await db.insert(products).values({
          id: 0,
          sku: "HOT-SKU-0",
          category: "hot",
          price: 1,
          stock: 0,
          attributes: { weight: 1, tags: ["hot"] },
        });
        const ops = Math.max(100, Math.round(500 * scale.opsScale));
        let applied = 0;

        const entry = await runConcurrent({
          suite: "oltp",
          scenario: `hotkey_${mode}_w${workers}`,
          db,
          datasetRows: 1,
          workers,
          ops,
          durability: ctx.durability,
          op: async (_opIdx) => {
            if (mode === "atomic_inc") {
              await retryOnConflict(() =>
                db.update(products).set({ stock: inc(1) }).where(eq(products.id, 0)),
              );
              applied += 1;
            } else {
              await retryOnConflict(
                () =>
                  db.tx(async (tx) => {
                    const [row] = await tx
                      .select({ stock: products.stock })
                      .from(products)
                      .where(eq(products.id, 0))
                      .limit(1);
                    const next = Number(row?.stock ?? 0) + 1;
                    await tx.update(products).set({ stock: next }).where(eq(products.id, 0));
                  }),
                100,
              );
              applied += 1;
            }
          },
          note: mode === "atomic_inc" ? "atomic inc(1) on int" : "db.tx RMW with OCC retry",
        });
        ctx.record(entry);

        const [finalRow] = await db
          .select({ stock: products.stock })
          .from(products)
          .where(eq(products.id, 0))
          .limit(1);
        const finalStock = Number(finalRow?.stock ?? 0);
        assert(
          finalStock === applied,
          `hotkey ${mode} w=${workers} lost update: expected ${applied}, got ${finalStock}`,
        );
      } finally {
        if (!ctx.keepDb) await h.closeAndRemove();
        else await h.closeOnly();
      }
    }
  }

  // ── 5. MVCC Churn, Long-Lived Snapshot, Vacuum & Compaction Lifecycle ───
  const mvccHandle = await openBenchDb(ctx.baseDir, "oltp_mvcc_lifecycle", largeSchema, {
    durability: ctx.durability,
    queryLog: false,
  });
  try {
    const db = mvccHandle.db;
    const seeded = await seedRelationalDb(db, scale, { includeEvents: false });
    const datasetRows = seeded.totalRows;

    const measureReads = async (phase: string) => {
      const pointSamples = new Float64Array(200);
      const rng = createRng(11001);
      for (let i = 0; i < pointSamples.length; i++) {
        const id = Math.floor(rng() * scale.orders);
        const t0 = performance.now();
        await db.select().from(orders).where(eq(orders.id, id)).limit(1);
        pointSamples[i] = performance.now() - t0;
      }
      const pLat = computeLatency(pointSamples);
      ctx.record({
        suite: "oltp",
        scenario: `mvcc_${phase}_point_lookup`,
        datasetRows,
        workers: 1,
        durability: ctx.durability,
        ops: pointSamples.length,
        seconds: pointSamples.reduce((a, b) => a + b, 0) / 1000,
        opsPerSec: pointSamples.length / Math.max(0.0001, pointSamples.reduce((a, b) => a + b, 0) / 1000),
        latency: pLat,
        resources: {
          rssBeforeMB: rssMB(),
          rssPeakMB: rssMB(),
          rssAfterMB: rssMB(),
          diskBytes: dirSizeBytes(mvccHandle.path),
          dirBytes: dirSizeBytes(mvccHandle.path),
        },
      });

      const rangeSamples = new Float64Array(50);
      for (let i = 0; i < rangeSamples.length; i++) {
        const start = Math.floor(rng() * Math.max(1, scale.orders - 100));
        const t0 = performance.now();
        await db
          .select()
          .from(orders)
          .where(and(gte(orders.id, start), lte(orders.id, start + 100)));
        rangeSamples[i] = performance.now() - t0;
      }
      const rLat = computeLatency(rangeSamples);
      ctx.record({
        suite: "oltp",
        scenario: `mvcc_${phase}_range_scan_100`,
        datasetRows,
        workers: 1,
        durability: ctx.durability,
        ops: rangeSamples.length,
        seconds: rangeSamples.reduce((a, b) => a + b, 0) / 1000,
        opsPerSec: rangeSamples.length / Math.max(0.0001, rangeSamples.reduce((a, b) => a + b, 0) / 1000),
        latency: rLat,
      });
    };

    // Baseline BEFORE churn
    await measureReads("before");
    const diskBefore = dirSizeBytes(mvccHandle.path);

    // Hold a long-lived snapshot tx while performing bulk churn
    let releaseSnapshot!: () => void;
    const snapshotReleased = new Promise<void>((res) => {
      releaseSnapshot = res;
    });
    let resolveReady!: () => void;
    const snapshotReady = new Promise<void>((res) => {
      resolveReady = res;
    });
    const snapshotDone = db.tx(
      async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, 0)).limit(1);
        resolveReady();
        await snapshotReleased;
      },
      { isolation: "snapshot" },
    );
    await snapshotReady;

    const churnSlice = Math.min(scale.churnSlice, scale.orders);
    let churnRowsUpdated = 0;
    const churnT0 = performance.now();
    try {
      for (let r = 0; r < scale.churnRounds; r++) {
        await db
          .update(orders)
          .set({ total: inc(1) })
          .where(and(gte(orders.id, 0), lte(orders.id, churnSlice - 1)));
        churnRowsUpdated += churnSlice;
      }
      const churnSec = (performance.now() - churnT0) / 1000;
      const diskDuring = dirSizeBytes(mvccHandle.path);

      ctx.record({
        suite: "oltp",
        scenario: "mvcc_churn_under_snapshot",
        datasetRows,
        workers: 1,
        durability: ctx.durability,
        ops: scale.churnRounds,
        rowsProcessed: churnRowsUpdated,
        seconds: churnSec,
        opsPerSec: scale.churnRounds / Math.max(0.0001, churnSec),
        rowsPerSec: churnRowsUpdated / Math.max(0.0001, churnSec),
        note: `disk ${(diskBefore / 1e6).toFixed(1)}MB -> ${(diskDuring / 1e6).toFixed(1)}MB`,
      });

      await measureReads("during");
    } finally {
      // Release long-lived snapshot and wait for tx to fully commit/drop guard
      releaseSnapshot();
      await snapshotDone;
    }

    // Benchmark vacuum()
    const vacBefore = await db.stats();
    const vacEntry = await runTimedPhase({
      suite: "oltp",
      scenario: "mvcc_vacuum",
      datasetRows,
      workers: 1,
      durability: ctx.durability,
      ops: 1,
      dbPath: mvccHandle.path,
      fn: async () => {
        const removed = await db.vacuum();
        return { rowsProcessed: removed, note: `removed ${removed} dead versions` };
      },
    });
    const vacAfter = await db.stats();
    ctx.record({
      ...vacEntry,
      engine: diffStats(vacBefore, vacAfter),
    });

    // Benchmark compact()
    const preCompactBytes = dirSizeBytes(mvccHandle.path);
    const cmpEntry = await runTimedPhase({
      suite: "oltp",
      scenario: "mvcc_compact",
      datasetRows,
      workers: 1,
      durability: ctx.durability,
      ops: 1,
      dbPath: mvccHandle.path,
      fn: async () => {
        await db.compact();
        const postCompactBytes = dirSizeBytes(mvccHandle.path);
        const reclaimed = Math.max(0, preCompactBytes - postCompactBytes);
        return {
          note: `reclaimed ${(reclaimed / 1e6).toFixed(2)} MB`,
        };
      },
    });
    ctx.record(cmpEntry);

    // Re-measure AFTER vacuum + compact
    await measureReads("after");
  } finally {
    if (!ctx.keepDb) await mvccHandle.closeAndRemove();
    else await mvccHandle.closeOnly();
  }

  // ── 6. HTTP Multi-Process (serve() + connect()) vs Embedded ─────────────
  const httpHandle = await openBenchDb(ctx.baseDir, "oltp_http", largeSchema, {
    durability: ctx.durability,
    queryLog: false,
  });
  let server: Awaited<ReturnType<typeof serve>> | undefined;
  let remoteDb: Database<typeof largeSchema> | undefined;
  try {
    const embeddedDb = httpHandle.db;
    const seeded = await seedRelationalDb(
      embeddedDb,
      { ...scale, orders: Math.min(scale.orders, 50_000), events: 0 },
      { includeEvents: false },
    );
    const datasetRows = seeded.totalRows;

    server = await serve(embeddedDb, { port: 0, token: "bench-token" });
    remoteDb = await connect(server.url, {
      schema: largeSchema,
      token: "bench-token",
    });

    const httpOps = Math.max(100, Math.round(500 * scale.opsScale));

    // Point lookups: Embedded vs HTTP
    for (const [label, target] of [
      ["embedded", embeddedDb],
      ["http", remoteDb],
    ] as const) {
      for (const workers of [1, 16]) {
        const rng = createRng(12001 + workers);
        const entry = await runConcurrent({
          suite: "oltp",
          scenario: `transport_${label}_point_lookup_w${workers}`,
          db: target,
          datasetRows,
          workers,
          ops: httpOps,
          durability: ctx.durability,
          op: async (_opIdx) => {
            const uid = Math.floor(rng() * scale.users);
            await target.select().from(users).where(eq(users.id, uid)).limit(1);
          },
        });
        ctx.record(entry);
      }

      // Mixed 90/10
      for (const workers of [1, 16]) {
        const rng = createRng(13001 + workers);
        const entry = await runConcurrent({
          suite: "oltp",
          scenario: `transport_${label}_mixed_90_10_w${workers}`,
          db: target,
          datasetRows,
          workers,
          ops: httpOps,
          durability: ctx.durability,
          op: async (_opIdx) => {
            const uid = Math.floor(rng() * scale.users);
            if (rng() < 0.9) {
              await target.select().from(users).where(eq(users.id, uid)).limit(1);
            } else {
              await retryOnConflict(() =>
                target.update(users).set({ balance: inc(1) }).where(eq(users.id, uid)),
              );
            }
          },
        });
        ctx.record(entry);
      }

      // Remote / Embedded tx()
      for (const workers of [1, 16]) {
        const rng = createRng(14001 + workers);
        const entry = await runConcurrent({
          suite: "oltp",
          scenario: `transport_${label}_tx_w${workers}`,
          db: target,
          datasetRows,
          workers,
          ops: Math.max(50, Math.round(httpOps * 0.4)),
          durability: ctx.durability,
          op: async (_opIdx) => {
            const uid = Math.floor(rng() * scale.users);
            for (let attempt = 0; attempt < 20; attempt++) {
              try {
                await target.tx(async (tx) => {
                  await tx.select().from(users).where(eq(users.id, uid)).limit(1);
                  await tx.update(users).set({ balance: inc(1) }).where(eq(users.id, uid));
                });
                return;
              } catch (err) {
                if (isConflictError(err) && attempt < 19) continue;
                throw err;
              }
            }
          },
        });
        ctx.record(entry);
      }
    }

    // Smoke-check raw SQL helper availability
    await remoteDb.execute("SELECT 1");
  } finally {
    remoteDb?.close();
    if (server) await server.close();
    if (!ctx.keepDb) await httpHandle.closeAndRemove();
    else await httpHandle.closeOnly();
  }

  ctx.log("[oltp] suite complete");
}
