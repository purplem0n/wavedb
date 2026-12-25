import { performance } from "node:perf_hooks";
import {
  and,
  count,
  eq,
  excluded,
  gt,
  index,
  int,
  real,
  table,
  text,
  timestamp,
  uniqueIndex,
} from "../../../../packages/wavedb/src/index.ts";
import {
  makeBlobPayload,
  makeOrderRow,
  makeTextPayload,
  seedRelationalDb,
} from "../datagen.ts";
import {
  computeLatency,
  diffStats,
  dirSizeBytes,
  openBenchDb,
  rssMB,
} from "../harness.ts";
import { blobItems, largeSchema, orders, users } from "../schema.ts";
import type { BenchContext } from "../types.ts";

// Standalone orders-shaped tables with controlled index counts (no FK overhead)
const ordersNoIdx = table("orders_0idx", {
  id: int().primaryKey(),
  userId: int("user_id").notNull(),
  status: text().notNull(),
  total: real().notNull(),
  createdAt: timestamp("created_at").notNull(),
  ref: text().notNull(),
});

const ordersOneIdx = table("orders_1idx", {
  id: int().primaryKey(),
  userId: int("user_id").notNull().index(),
  status: text().notNull(),
  total: real().notNull(),
  createdAt: timestamp("created_at").notNull(),
  ref: text().notNull(),
});

const ordersFiveIdx = table(
  "orders_5idx",
  {
    id: int().primaryKey(),
    userId: int("user_id").notNull().index(),
    status: text().notNull().index(),
    total: real().notNull(),
    createdAt: timestamp("created_at").notNull(),
    ref: text().notNull(),
  },
  (t) => ({
    indexes: [
      uniqueIndex("orders_5idx_ref_uniq").on(t.ref),
      index("orders_5idx_user_created_idx").on(t.userId, t.createdAt),
      index("orders_5idx_status_created_idx").on(t.status, t.createdAt),
    ],
  }),
);

const wideText = table("wide_text", {
  id: int().primaryKey(),
  kind: text().notNull().index(),
  payload: text().notNull(),
});

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`[ingest] Assertion failed: ${msg}`);
}

async function runBatchLoad(
  ctx: BenchContext,
  opts: {
    dbName: string;
    scenario: string;
    durability: "sync" | "async";
    batchSize: number;
    rowCount: number;
    tbl: typeof ordersNoIdx | typeof ordersOneIdx | typeof ordersFiveIdx;
    schema: Record<string, any>;
    note?: string;
  },
): Promise<void> {
  const handle = await openBenchDb(ctx.baseDir, opts.dbName, opts.schema, {
    durability: opts.durability,
    queryLog: false,
  });
  const { db, path } = handle;
  try {
    const statsBefore = await db.stats();
    const rssBefore = rssMB();
    let rssPeak = rssBefore;
    const t0 = performance.now();
    let commits = 0;

    for (let start = 1; start <= opts.rowCount; start += opts.batchSize) {
      const end = Math.min(start + opts.batchSize - 1, opts.rowCount);
      const batch = new Array(end - start + 1);
      for (let id = start; id <= end; id++) {
        batch[id - start] = makeOrderRow(id, ctx.scale.users);
      }
      await db.tx(async (tx) => {
        await tx.insert(opts.tbl).values(batch);
      });
      commits++;
      if ((commits & 15) === 0) {
        const cur = rssMB();
        if (cur > rssPeak) rssPeak = cur;
      }
    }

    const seconds = (performance.now() - t0) / 1000;
    const rssAfter = rssMB();
    if (rssAfter > rssPeak) rssPeak = rssAfter;
    const statsAfter = await db.stats();
    const engine = diffStats(statsBefore, statsAfter);
    const dirBytes = dirSizeBytes(path);

    const [{ n }] = await db.select({ n: count() }).from(opts.tbl);
    assert(Number(n) === opts.rowCount, `${opts.scenario}: expected ${opts.rowCount} rows, got ${n}`);

    ctx.record({
      suite: "ingest",
      scenario: opts.scenario,
      datasetRows: opts.rowCount,
      workers: 1,
      durability: opts.durability,
      ops: commits,
      rowsProcessed: opts.rowCount,
      seconds,
      opsPerSec: commits / seconds,
      rowsPerSec: opts.rowCount / seconds,
      resources: {
        rssBeforeMB: rssBefore,
        rssPeakMB: rssPeak,
        rssAfterMB: rssAfter,
        diskBytes: statsAfter.diskBytes,
        dirBytes,
        bytesPerRow: dirBytes / opts.rowCount,
      },
      engine,
      note: opts.note,
    });
  } finally {
    if (ctx.keepDb) {
      await handle.closeOnly();
    } else {
      await handle.closeAndRemove();
    }
  }
}

export async function runIngestSuite(ctx: BenchContext): Promise<void> {
  const orderCount = ctx.scale.orders;
  ctx.log(`[ingest] Starting suite (orders=${orderCount}, tier=${ctx.scale.tier})`);

  // -------------------------------------------------------------------------
  // 1. Batch size scaling (100, 1000, 5000 rows/tx) loading orders (async)
  // -------------------------------------------------------------------------
  for (const batchSize of [100, 1000, 5000]) {
    await runBatchLoad(ctx, {
      dbName: `ingest_batch_async_${batchSize}`,
      scenario: `batch_async_${batchSize}`,
      durability: "async",
      batchSize,
      rowCount: orderCount,
      tbl: ordersFiveIdx,
      schema: { ordersFiveIdx },
      note: `batchSize=${batchSize}, 5-index orders`,
    });
  }

  // -------------------------------------------------------------------------
  // 2. Durable (sync) batched ingest (1000 and 5000 rows/tx)
  // -------------------------------------------------------------------------
  for (const batchSize of [1000, 5000]) {
    await runBatchLoad(ctx, {
      dbName: `ingest_batch_sync_${batchSize}`,
      scenario: `batch_sync_${batchSize}`,
      durability: "sync",
      batchSize,
      rowCount: orderCount,
      tbl: ordersFiveIdx,
      schema: { ordersFiveIdx },
      note: `batchSize=${batchSize}, durable sync`,
    });
  }

  // -------------------------------------------------------------------------
  // 3. Index write-amplification scaling (0, 1, 5 secondary/composite/unique)
  // -------------------------------------------------------------------------
  const idxVariants: Array<{
    label: string;
    tbl: typeof ordersNoIdx | typeof ordersOneIdx | typeof ordersFiveIdx;
    key: string;
    note: string;
  }> = [
    { label: "idx_amp_0idx", tbl: ordersNoIdx, key: "ordersNoIdx", note: "PK only (0 secondary indexes)" },
    { label: "idx_amp_1idx", tbl: ordersOneIdx, key: "ordersOneIdx", note: "PK + 1 secondary index (user_id)" },
    { label: "idx_amp_5idx", tbl: ordersFiveIdx, key: "ordersFiveIdx", note: "PK + 2 secondary + 1 unique + 2 composite" },
  ];
  for (const v of idxVariants) {
    await runBatchLoad(ctx, {
      dbName: `ingest_${v.label}`,
      scenario: v.label,
      durability: "async",
      batchSize: 1000,
      rowCount: orderCount,
      tbl: v.tbl,
      schema: { [v.key]: v.tbl },
      note: v.note,
    });
  }

  // -------------------------------------------------------------------------
  // 4. Wide payload & BLOB sizing (128B, 1KB, 8KB, 64KB)
  //    Target ~32 MB payload per tier (scaled down slightly for quick tier)
  // -------------------------------------------------------------------------
  const targetPayloadBytes = ctx.scale.tier === "quick" ? 16 * 1024 * 1024 : 32 * 1024 * 1024;
  const payloadSizes = [128, 1024, 8192, 65536];

  for (const sz of payloadSizes) {
    const rowCount = Math.max(200, Math.floor(targetPayloadBytes / sz));
    const batchSize = sz >= 65536 ? 50 : sz >= 8192 ? 200 : 1000;
    const label = sz >= 1024 ? `${sz / 1024}KB` : `${sz}B`;

    // Text payload tier
    {
      const handle = await openBenchDb(ctx.baseDir, `ingest_wide_text_${label}`, { wideText }, {
        durability: "async",
        queryLog: false,
      });
      const { db, path } = handle;
      try {
        const statsBefore = await db.stats();
        const rssBefore = rssMB();
        let rssPeak = rssBefore;
        const t0 = performance.now();
        let commits = 0;

        for (let start = 1; start <= rowCount; start += batchSize) {
          const end = Math.min(start + batchSize - 1, rowCount);
          const batch = new Array(end - start + 1);
          for (let id = start; id <= end; id++) {
            batch[id - start] = { id, kind: label, payload: makeTextPayload(sz, id) };
          }
          await db.tx(async (tx) => {
            await tx.insert(wideText).values(batch);
          });
          commits++;
          const cur = rssMB();
          if (cur > rssPeak) rssPeak = cur;
        }

        const seconds = (performance.now() - t0) / 1000;
        const statsAfter = await db.stats();
        const engine = diffStats(statsBefore, statsAfter);
        const dirBytes = dirSizeBytes(path);
        const totalMB = (rowCount * sz) / (1024 * 1024);

        const [{ n }] = await db.select({ n: count() }).from(wideText);
        assert(Number(n) === rowCount, `wide_text_${label}: expected ${rowCount} rows, got ${n}`);

        ctx.record({
          suite: "ingest",
          scenario: `wide_text_${label}`,
          datasetRows: rowCount,
          workers: 1,
          durability: "async",
          ops: commits,
          rowsProcessed: rowCount,
          seconds,
          opsPerSec: commits / seconds,
          rowsPerSec: rowCount / seconds,
          mbPerSec: totalMB / seconds,
          resources: {
            rssBeforeMB: rssBefore,
            rssPeakMB: rssPeak,
            rssAfterMB: rssMB(),
            diskBytes: statsAfter.diskBytes,
            dirBytes,
            bytesPerRow: dirBytes / rowCount,
          },
          engine,
          note: `${totalMB.toFixed(1)} MB total text payload`,
        });
      } finally {
        if (ctx.keepDb) await handle.closeOnly();
        else await handle.closeAndRemove();
      }
    }

    // BLOB payload tier
    {
      const handle = await openBenchDb(ctx.baseDir, `ingest_wide_blob_${label}`, { blobItems }, {
        durability: "async",
        queryLog: false,
      });
      const { db, path } = handle;
      try {
        const statsBefore = await db.stats();
        const rssBefore = rssMB();
        let rssPeak = rssBefore;
        const t0 = performance.now();
        let commits = 0;

        for (let start = 1; start <= rowCount; start += batchSize) {
          const end = Math.min(start + batchSize - 1, rowCount);
          const batch = new Array(end - start + 1);
          for (let id = start; id <= end; id++) {
            batch[id - start] = { id, kind: label, data: makeBlobPayload(sz, id) };
          }
          await db.tx(async (tx) => {
            await tx.insert(blobItems).values(batch);
          });
          commits++;
          const cur = rssMB();
          if (cur > rssPeak) rssPeak = cur;
        }

        const seconds = (performance.now() - t0) / 1000;
        const statsAfter = await db.stats();
        const engine = diffStats(statsBefore, statsAfter);
        const dirBytes = dirSizeBytes(path);
        const totalMB = (rowCount * sz) / (1024 * 1024);

        const [{ n }] = await db.select({ n: count() }).from(blobItems);
        assert(Number(n) === rowCount, `wide_blob_${label}: expected ${rowCount} rows, got ${n}`);

        ctx.record({
          suite: "ingest",
          scenario: `wide_blob_${label}`,
          datasetRows: rowCount,
          workers: 1,
          durability: "async",
          ops: commits,
          rowsProcessed: rowCount,
          seconds,
          opsPerSec: commits / seconds,
          rowsPerSec: rowCount / seconds,
          mbPerSec: totalMB / seconds,
          resources: {
            rssBeforeMB: rssBefore,
            rssPeakMB: rssPeak,
            rssAfterMB: rssMB(),
            diskBytes: statsAfter.diskBytes,
            dirBytes,
            bytesPerRow: dirBytes / rowCount,
          },
          engine,
          note: `${totalMB.toFixed(1)} MB total BLOB payload`,
        });
      } finally {
        if (ctx.keepDb) await handle.closeOnly();
        else await handle.closeAndRemove();
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Upsert (ON CONFLICT DO UPDATE & DO NOTHING) at scale
  //    Seed base rows, then run mixed 50% new / 50% conflicting batched upserts
  // -------------------------------------------------------------------------
  {
    const baseCount = Math.floor(orderCount / 2);
    const upsertTotal = Math.floor(orderCount / 2); // half conflicting, half new
    const half = Math.floor(upsertTotal / 2);
    const batchSize = 1000;

    // 5a. ON CONFLICT DO UPDATE
    const hUpd = await openBenchDb(ctx.baseDir, "ingest_upsert_update", { ordersFiveIdx }, {
      durability: "async",
      queryLog: false,
    });
    try {
      for (let start = 1; start <= baseCount; start += batchSize) {
        const end = Math.min(start + batchSize - 1, baseCount);
        const batch: ReturnType<typeof makeOrderRow>[] = [];
        for (let id = start; id <= end; id++) batch.push(makeOrderRow(id, ctx.scale.users));
        await hUpd.db.tx(async (tx) => {
          await tx.insert(ordersFiveIdx).values(batch);
        });
      }

      const statsBefore = await hUpd.db.stats();
      const rssBefore = rssMB();
      const t0 = performance.now();
      let commits = 0;

      for (let i = 0; i < upsertTotal; i += batchSize) {
        const countInBatch = Math.min(batchSize, upsertTotal - i);
        const batch = new Array(countInBatch);
        for (let j = 0; j < countInBatch; j++) {
          const idx = i + j;
          if (idx < half) {
            const id = idx + 1;
            const row = makeOrderRow(id, ctx.scale.users);
            batch[j] = { ...row, status: "delivered", total: 999.99 };
          } else {
            const id = baseCount + (idx - half) + 1;
            batch[j] = makeOrderRow(id, ctx.scale.users);
          }
        }
        await hUpd.db.tx(async (tx) => {
          await tx
            .insert(ordersFiveIdx)
            .values(batch)
            .onConflictDoUpdate({
              target: ordersFiveIdx.id,
              set: {
                status: excluded(ordersFiveIdx.status),
                total: excluded(ordersFiveIdx.total),
              },
            });
        });
        commits++;
      }

      const seconds = (performance.now() - t0) / 1000;
      const statsAfter = await hUpd.db.stats();
      const expectedTotal = baseCount + (upsertTotal - half);
      const [{ n }] = await hUpd.db.select({ n: count() }).from(ordersFiveIdx);
      assert(Number(n) === expectedTotal, `upsert_do_update: expected ${expectedTotal}, got ${n}`);
      const sampleUpdated = await hUpd.db
        .select()
        .from(ordersFiveIdx)
        .where(eq(ordersFiveIdx.id, 1))
        .first();
      assert(
        sampleUpdated?.status === "delivered" && sampleUpdated?.total === 999.99,
        `upsert_do_update: row 1 not updated (${JSON.stringify(sampleUpdated)})`,
      );

      ctx.record({
        suite: "ingest",
        scenario: "upsert_do_update_50_50",
        datasetRows: expectedTotal,
        workers: 1,
        durability: "async",
        ops: commits,
        rowsProcessed: upsertTotal,
        seconds,
        opsPerSec: commits / seconds,
        rowsPerSec: upsertTotal / seconds,
        resources: {
          rssBeforeMB: rssBefore,
          rssPeakMB: rssMB(),
          rssAfterMB: rssMB(),
          diskBytes: statsAfter.diskBytes,
          dirBytes: dirSizeBytes(hUpd.path),
          bytesPerRow: dirSizeBytes(hUpd.path) / expectedTotal,
        },
        engine: diffStats(statsBefore, statsAfter),
        note: `50% conflict / 50% new on base=${baseCount}`,
      });
    } finally {
      if (ctx.keepDb) await hUpd.closeOnly();
      else await hUpd.closeAndRemove();
    }

    // 5b. ON CONFLICT DO NOTHING
    const hNop = await openBenchDb(ctx.baseDir, "ingest_upsert_nothing", { ordersFiveIdx }, {
      durability: "async",
      queryLog: false,
    });
    try {
      for (let start = 1; start <= baseCount; start += batchSize) {
        const end = Math.min(start + batchSize - 1, baseCount);
        const batch: ReturnType<typeof makeOrderRow>[] = [];
        for (let id = start; id <= end; id++) batch.push(makeOrderRow(id, ctx.scale.users));
        await hNop.db.tx(async (tx) => {
          await tx.insert(ordersFiveIdx).values(batch);
        });
      }

      const origRow1 = await hNop.db
        .select()
        .from(ordersFiveIdx)
        .where(eq(ordersFiveIdx.id, 1))
        .first();
      const statsBefore = await hNop.db.stats();
      const rssBefore = rssMB();
      const t0 = performance.now();
      let commits = 0;

      for (let i = 0; i < upsertTotal; i += batchSize) {
        const countInBatch = Math.min(batchSize, upsertTotal - i);
        const batch = new Array(countInBatch);
        for (let j = 0; j < countInBatch; j++) {
          const idx = i + j;
          if (idx < half) {
            const id = idx + 1;
            const row = makeOrderRow(id, ctx.scale.users);
            batch[j] = { ...row, status: "cancelled", total: 1234.56 };
          } else {
            const id = baseCount + (idx - half) + 1;
            batch[j] = makeOrderRow(id, ctx.scale.users);
          }
        }
        await hNop.db.tx(async (tx) => {
          await tx.insert(ordersFiveIdx).values(batch).onConflictDoNothing({ target: ordersFiveIdx.id });
        });
        commits++;
      }

      const seconds = (performance.now() - t0) / 1000;
      const statsAfter = await hNop.db.stats();
      const expectedTotal = baseCount + (upsertTotal - half);
      const [{ n }] = await hNop.db.select({ n: count() }).from(ordersFiveIdx);
      assert(Number(n) === expectedTotal, `upsert_do_nothing: expected ${expectedTotal}, got ${n}`);
      const afterRow1 = await hNop.db
        .select()
        .from(ordersFiveIdx)
        .where(eq(ordersFiveIdx.id, 1))
        .first();
      assert(
        afterRow1?.status === origRow1?.status && afterRow1?.total === origRow1?.total,
        "upsert_do_nothing: conflicting row 1 was modified",
      );

      ctx.record({
        suite: "ingest",
        scenario: "upsert_do_nothing_50_50",
        datasetRows: expectedTotal,
        workers: 1,
        durability: "async",
        ops: commits,
        rowsProcessed: upsertTotal,
        seconds,
        opsPerSec: commits / seconds,
        rowsPerSec: upsertTotal / seconds,
        resources: {
          rssBeforeMB: rssBefore,
          rssPeakMB: rssMB(),
          rssAfterMB: rssMB(),
          diskBytes: statsAfter.diskBytes,
          dirBytes: dirSizeBytes(hNop.path),
          bytesPerRow: dirSizeBytes(hNop.path) / expectedTotal,
        },
        engine: diffStats(statsBefore, statsAfter),
        note: `50% conflict / 50% new on base=${baseCount}`,
      });
    } finally {
      if (ctx.keepDb) await hNop.closeOnly();
      else await hNop.closeAndRemove();
    }
  }

  // -------------------------------------------------------------------------
  // 6. Secondary index backfill (CREATE INDEX via SQL) on populated large table
  // -------------------------------------------------------------------------
  {
    const handle = await openBenchDb(ctx.baseDir, "ingest_index_backfill", { ordersNoIdx }, {
      durability: "async",
      queryLog: false,
    });
    const { db, path } = handle;
    try {
      const batchSize = 2000;
      for (let start = 1; start <= orderCount; start += batchSize) {
        const end = Math.min(start + batchSize - 1, orderCount);
        const batch = new Array(end - start + 1);
        for (let id = start; id <= end; id++) batch[id - start] = makeOrderRow(id, ctx.scale.users);
        await db.tx(async (tx) => {
          await tx.insert(ordersNoIdx).values(batch);
        });
      }

      const statsBefore = await db.stats();
      const rssBefore = rssMB();
      const t0 = performance.now();
      await db.execute("CREATE INDEX orders_0idx_user_id_idx ON orders_0idx (user_id)");
      const seconds = (performance.now() - t0) / 1000;
      const statsAfter = await db.stats();
      const dirBytes = dirSizeBytes(path);

      const plan = await db
        .select()
        .from(ordersNoIdx)
        .where(eq(ordersNoIdx.userId, 42))
        .explain();
      const planText = plan.join("\n").toLowerCase();
      assert(
        planText.includes("index") || planText.includes("orders_0idx_user_id_idx"),
        `index_backfill: EXPLAIN did not use new index: ${planText}`,
      );

      ctx.record({
        suite: "ingest",
        scenario: "secondary_index_backfill",
        datasetRows: orderCount,
        workers: 1,
        durability: "async",
        ops: 1,
        rowsProcessed: orderCount,
        seconds,
        opsPerSec: 1 / seconds,
        rowsPerSec: orderCount / seconds,
        resources: {
          rssBeforeMB: rssBefore,
          rssPeakMB: rssMB(),
          rssAfterMB: rssMB(),
          diskBytes: statsAfter.diskBytes,
          dirBytes,
          bytesPerRow: dirBytes / orderCount,
        },
        engine: diffStats(statsBefore, statsAfter),
        note: `EXPLAIN verified: ${plan[0] ?? ""}`,
      });
    } finally {
      if (ctx.keepDb) await handle.closeOnly();
      else await handle.closeAndRemove();
    }
  }

  // -------------------------------------------------------------------------
  // 7. Cold reopen & first-query latency on populated multi-table large DB
  // -------------------------------------------------------------------------
  {
    const dbName = "ingest_cold_reopen";
    const h1 = await openBenchDb(ctx.baseDir, dbName, largeSchema, {
      durability: "async",
      queryLog: false,
    });
    const seeded = await seedRelationalDb(h1.db, ctx.scale, { includeEvents: true });
    await h1.closeOnly();

    const tReopen = performance.now();
    const h2 = await openBenchDb(ctx.baseDir, dbName, largeSchema, {
      durability: "async",
      queryLog: false,
    });
    const reopenMs = performance.now() - tReopen;
    const reopenSec = reopenMs / 1000;
    try {
      const stats = await h2.db.stats();
      const dirBytes = dirSizeBytes(h2.path);

      ctx.record({
        suite: "ingest",
        scenario: "cold_reopen",
        datasetRows: seeded.totalRows,
        workers: 1,
        durability: "async",
        ops: 1,
        seconds: reopenSec,
        opsPerSec: 1 / reopenSec,
        latency: computeLatency(new Float64Array([reopenMs])),
        resources: {
          rssBeforeMB: rssMB(),
          rssPeakMB: rssMB(),
          rssAfterMB: rssMB(),
          diskBytes: stats.diskBytes,
          dirBytes,
          bytesPerRow: dirBytes / seeded.totalRows,
        },
      });

      // Cold first point lookup
      const targetUser = Math.max(1, Math.floor(ctx.scale.users / 2));
      const tPoint = performance.now();
      const pt = await h2.db.select().from(users).where(eq(users.id, targetUser)).first();
      const pointMs = performance.now() - tPoint;
      assert(pt !== undefined && pt.id === targetUser, "cold_point_lookup failed");

      ctx.record({
        suite: "ingest",
        scenario: "cold_first_point_lookup",
        datasetRows: seeded.totalRows,
        workers: 1,
        durability: "async",
        ops: 1,
        seconds: pointMs / 1000,
        opsPerSec: 1000 / Math.max(pointMs, 0.001),
        latency: computeLatency(new Float64Array([pointMs])),
      });

      // Cold first range scan (100 rows on orders)
      const rangeStart = Math.max(1, Math.floor(ctx.scale.orders / 2));
      const tRange = performance.now();
      const rows = await h2.db
        .select()
        .from(orders)
        .where(and(gt(orders.id, rangeStart)))
        .limit(100);
      const rangeMs = performance.now() - tRange;
      assert(rows.length === 100, `cold_range_scan: expected 100 rows, got ${rows.length}`);

      ctx.record({
        suite: "ingest",
        scenario: "cold_first_range_scan_100",
        datasetRows: seeded.totalRows,
        workers: 1,
        durability: "async",
        ops: 1,
        rowsProcessed: rows.length,
        seconds: rangeMs / 1000,
        opsPerSec: 1000 / Math.max(rangeMs, 0.001),
        latency: computeLatency(new Float64Array([rangeMs])),
      });
    } finally {
      if (ctx.keepDb) await h2.closeOnly();
      else await h2.closeAndRemove();
    }
  }

  ctx.log("[ingest] Suite complete.");
}
