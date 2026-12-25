// Large-scale read-only query benchmark suite for WaveDB.
// Covers point lookups, secondary index selectivity, range scans & pagination,
// multi-table JOINs, API layer comparison, analytical aggregations, JSON/text filtering,
// and EXPLAIN index-plan verification.

import {
  and,
  asc,
  avg,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  jsonGet,
  like,
  lt,
  max,
  min,
  sql,
  sum,
} from "../../../../packages/wavedb/src/index.ts";
import {
  BASE_TS_MS,
  createRng,
  createZipf,
  seedRelationalDb,
} from "../datagen.ts";
import {
  formatEntryLine,
  openBenchDb,
  runConcurrent,
  runTimedPhase,
} from "../harness.ts";
import {
  CATEGORIES,
  REGIONS,
  STATUSES,
  largeSchema,
  orderItems,
  orders,
  products,
  users,
} from "../schema.ts";
import { scaleOps, type BenchContext, type BenchEntry } from "../types.ts";

const SUITE = "queries";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`[queries suite assertion failed] ${msg}`);
  }
}

function record(ctx: BenchContext, entry: BenchEntry): void {
  ctx.record(entry);
}

function formatRef(id: number): string {
  return `ORD-${String(id).padStart(9, "0")}`;
}

function expectedOrderTotalSum(n: number): number {
  // makeOrderRow: total = ((id % 1000) + 1) * 0.5 for id in [0, n-1]
  const fullCycles = Math.floor(n / 1000);
  const rem = n % 1000;
  // sum_{k=0..999} (k + 1) * 0.5 = 1000 * 1001 / 4 = 250250
  const remSum = (rem * (rem + 1)) / 4;
  return fullCycles * 250_250 + remSum;
}

function planMentionsIndex(rows: unknown[]): boolean {
  const text = JSON.stringify(rows).toLowerCase();
  return text.includes("index") || text.includes("pk") || text.includes("seek") || text.includes("primary");
}

function planIsFullScanOnly(rows: unknown[]): boolean {
  const text = JSON.stringify(rows).toLowerCase();
  const hasFullScan = text.includes("full scan") || text.includes("seq scan") || text.includes("table scan");
  return hasFullScan && !planMentionsIndex(rows);
}

export async function runQueriesSuite(ctx: BenchContext): Promise<void> {
  const { scale, durability } = ctx;
  const handle = await openBenchDb(ctx.baseDir, "queries-relational", largeSchema, {
    durability,
    queryLog: false,
  });
  const { db, path: dbPath } = handle;

  try {
    // ── Seed one shared 5-table relational database ───────────────────────
    const seedEntry = await runTimedPhase({
      suite: SUITE,
      scenario: "seed_relational_db",
      db,
      dbPath,
      datasetRows: 0,
      durability,
      fn: async () => {
        const res = await seedRelationalDb(db, scale, {
          batchSize: 2_000,
          includeEvents: true,
        });
        return {
          ops: 1,
          rowsProcessed: res.totalRows,
          datasetRows: res.totalRows,
          note: `users=${res.counts.users} orders=${res.counts.orders} items=${res.counts.orderItems}`,
        };
      },
    });
    record(ctx, seedEntry);

    const orderCount = scale.orders;
    const userCount = scale.users;
    const productCount = scale.products;
    const totalRows = seedEntry.datasetRows;
    const ordersPerUser = orderCount / userCount;

    // ── 8. EXPLAIN verification (run upfront to fail fast on bad plans) ───
    const explainChecks: Array<{ name: string; query: string; params?: unknown[] }> = [
      {
        name: "explain_pk_lookup",
        query: `SELECT id, user_id, total FROM "orders" WHERE id = ?`,
        params: [Math.floor(orderCount / 2)],
      },
      {
        name: "explain_unique_ref",
        query: `SELECT id, user_id, total FROM "orders" WHERE ref = ?`,
        params: [formatRef(Math.floor(orderCount / 2))],
      },
      {
        name: "explain_secondary_user_id",
        query: `SELECT id, status, total FROM "orders" WHERE user_id = ?`,
        params: [42 % userCount],
      },
      {
        name: "explain_composite_user_created",
        query: `SELECT id, total FROM "orders" WHERE user_id = ? AND created_at = ?`,
        params: [42 % userCount, BASE_TS_MS + (42 % userCount) * 1_000],
      },
    ];

    const explainEntry = await runTimedPhase({
      suite: SUITE,
      scenario: "explain_index_verification",
      db,
      dbPath,
      datasetRows: orderCount,
      durability,
      fn: async () => {
        let verified = 0;
        for (const check of explainChecks) {
          const res = await db.execute(`EXPLAIN ${check.query}`, check.params ?? []);
          assert(res.length > 0, `${check.name} returned empty EXPLAIN plan`);
          assert(
            planMentionsIndex(res) && !planIsFullScanOnly(res),
            `${check.name} did not choose an index plan: ${JSON.stringify(res)}`,
          );
          verified++;
        }
        return {
          ops: verified,
          note: `${verified}/${explainChecks.length} index plans verified`,
        };
      },
    });
    record(ctx, explainEntry);

    // ── 1. Point lookups: PK, UNIQUE ref, composite (userId, createdAt) ───
    const pointOps = scaleOps(10_000, scale, 500);
    const pointWorkers = [1, 16];

    for (const dist of ["uniform", "zipf"] as const) {
      for (const w of pointWorkers) {
        const pickId =
          dist === "uniform"
            ? (() => {
                const rng = createRng(1001 + w);
                return () => Math.floor(rng() * orderCount);
              })()
            : createZipf(orderCount, 0.99, 2002 + w);

        // PK lookup
        record(
          ctx,
          await runConcurrent({
            suite: SUITE,
            scenario: `point_pk_${dist}`,
            db,
            dbPath,
            datasetRows: orderCount,
            workers: w,
            ops: pointOps,
            durability,
            warmup: async () => {
              const r = await db.select().from(orders).where(eq(orders.id, 0));
              assert(r.length === 1, "warmup PK lookup failed");
            },
            op: async () => {
              const id = pickId();
              const rows = await db.select().from(orders).where(eq(orders.id, id));
              assert(rows.length === 1 && rows[0]!.id === id, `PK lookup mismatch for id=${id}`);
            },
            rowsProcessed: pointOps,
          }),
        );

        // UNIQUE index `ref` lookup
        const pickRefId =
          dist === "uniform"
            ? (() => {
                const rng = createRng(3001 + w);
                return () => Math.floor(rng() * orderCount);
              })()
            : createZipf(orderCount, 0.99, 4002 + w);

        record(
          ctx,
          await runConcurrent({
            suite: SUITE,
            scenario: `point_unique_ref_${dist}`,
            db,
            dbPath,
            datasetRows: orderCount,
            workers: w,
            ops: pointOps,
            durability,
            warmup: async () => {
              const r = await db.select().from(orders).where(eq(orders.ref, formatRef(0)));
              assert(r.length === 1, "warmup unique ref lookup failed");
            },
            op: async () => {
              const id = pickRefId();
              const ref = formatRef(id);
              const rows = await db.select().from(orders).where(eq(orders.ref, ref));
              assert(rows.length === 1 && rows[0]!.ref === ref, `unique ref mismatch for ref=${ref}`);
            },
            rowsProcessed: pointOps,
          }),
        );

        // Composite index (userId, createdAt) lookup
        const pickCompId =
          dist === "uniform"
            ? (() => {
                const rng = createRng(5001 + w);
                return () => Math.floor(rng() * orderCount);
              })()
            : createZipf(orderCount, 0.99, 6002 + w);

        record(
          ctx,
          await runConcurrent({
            suite: SUITE,
            scenario: `point_composite_user_created_${dist}`,
            db,
            dbPath,
            datasetRows: orderCount,
            workers: w,
            ops: pointOps,
            durability,
            warmup: async () => {
              const r = await db
                .select()
                .from(orders)
                .where(and(eq(orders.userId, 0), eq(orders.createdAt, new Date(BASE_TS_MS))));
              assert(r.length === 1, "warmup composite lookup failed");
            },
            op: async () => {
              const id = pickCompId();
              const userId = id % userCount;
              const createdAt = new Date(BASE_TS_MS + id * 1_000);
              const rows = await db
                .select()
                .from(orders)
                .where(and(eq(orders.userId, userId), eq(orders.createdAt, createdAt)));
              assert(rows.length === 1 && rows[0]!.id === id, `composite mismatch for id=${id}`);
            },
            rowsProcessed: pointOps,
          }),
        );
      }
    }

    // ── 2. Secondary index selectivity sweep ──────────────────────────────
    const secOps = scaleOps(2_000, scale, 100);
    const secRng1 = createRng(7001);
    const expectedMinPerUser = Math.floor(ordersPerUser);
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "sec_orders_by_user_id",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: secOps,
        durability,
        op: async () => {
          const uid = Math.floor(secRng1() * userCount);
          const rows = await db.select().from(orders).where(eq(orders.userId, uid));
          assert(rows.length >= expectedMinPerUser, `orders by userId=${uid} returned ${rows.length}`);
        },
        rowsProcessed: secOps * Math.round(ordersPerUser),
        note: `~${ordersPerUser.toFixed(1)} rows/op`,
      }),
    );

    const secRng2 = createRng(7002);
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "sec_users_by_region_limit100",
        db,
        dbPath,
        datasetRows: userCount,
        workers: 1,
        ops: secOps,
        durability,
        op: async () => {
          const region = REGIONS[Math.floor(secRng2() * REGIONS.length)]!;
          const rows = await db.select().from(users).where(eq(users.region, region)).limit(100);
          assert(rows.length === 100, `users by region=${region} expected 100, got ${rows.length}`);
        },
        rowsProcessed: secOps * 100,
        note: "10% selectivity, LIMIT 100",
      }),
    );

    const secRng3 = createRng(7003);
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "sec_orders_by_status_limit100",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: secOps,
        durability,
        op: async () => {
          const status = STATUSES[Math.floor(secRng3() * STATUSES.length)]!;
          const rows = await db.select().from(orders).where(eq(orders.status, status)).limit(100);
          assert(rows.length === 100, `orders by status=${status} expected 100, got ${rows.length}`);
        },
        rowsProcessed: secOps * 100,
        note: "20% selectivity, LIMIT 100",
      }),
    );

    // Full scan baseline (single timed phase counting all matching status rows)
    const statusTarget = STATUSES[0];
    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "sec_orders_status_full_scan",
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.status, statusTarget));
          const expected = Math.ceil(orderCount / STATUSES.length);
          assert(rows.length === expected, `full scan status=${statusTarget} expected ${expected}, got ${rows.length}`);
          return { ops: 1, rowsProcessed: rows.length };
        },
      }),
    );

    // ── 3. Range scans & Pagination ───────────────────────────────────────
    const rangeOps = scaleOps(2_000, scale, 100);
    for (const width of [100, 1_000]) {
      const rng = createRng(8000 + width);
      record(
        ctx,
        await runConcurrent({
          suite: SUITE,
          scenario: `range_pk_${width}`,
          db,
          dbPath,
          datasetRows: orderCount,
          workers: 1,
          ops: rangeOps,
          durability,
          op: async () => {
            const start = Math.floor(rng() * Math.max(1, orderCount - width));
            const rows = await db
              .select()
              .from(orders)
              .where(and(gte(orders.id, start), lt(orders.id, start + width)));
            assert(rows.length === width, `range ${width} from ${start} returned ${rows.length}`);
          },
          rowsProcessed: rangeOps * width,
        }),
      );
    }

    // Reverse DESC top-K (LIMIT 50)
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "range_reverse_desc_top50",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: rangeOps,
        durability,
        op: async () => {
          const rows = await db.select().from(orders).orderBy(desc(orders.id)).limit(50);
          assert(rows.length === 50 && rows[0]!.id === orderCount - 1, "reverse top-50 mismatch");
        },
        rowsProcessed: rangeOps * 50,
      }),
    );

    // Keyset pagination vs Deep OFFSET pagination
    const pageOps = scaleOps(500, scale, 50);
    const deepOffset = Math.min(50_000, Math.max(0, orderCount - 50));
    const cursorId = deepOffset > 0 ? deepOffset - 1 : 0;

    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "pagination_keyset_limit50",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: pageOps,
        durability,
        op: async () => {
          const rows = await db
            .select()
            .from(orders)
            .where(gt(orders.id, cursorId))
            .orderBy(asc(orders.id))
            .limit(50);
          assert(rows.length === 50 && rows[0]!.id === cursorId + 1, "keyset pagination mismatch");
        },
        rowsProcessed: pageOps * 50,
        note: `cursor=${cursorId}`,
      }),
    );

    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: `pagination_offset_${deepOffset}_limit50`,
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: Math.min(pageOps, 100),
        durability,
        op: async () => {
          const rows = await db
            .select()
            .from(orders)
            .orderBy(asc(orders.id))
            .limit(50)
            .offset(deepOffset);
          assert(rows.length === 50 && rows[0]!.id === deepOffset, "deep offset pagination mismatch");
        },
        rowsProcessed: Math.min(pageOps, 100) * 50,
        note: `offset=${deepOffset}`,
      }),
    );

    // ── 4. Multi-table JOINs ──────────────────────────────────────────────
    const joinOps = scaleOps(500, scale, 50);
    const joinRng1 = createRng(9001);
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "join_2way_orders_users_region_limit100",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: joinOps,
        durability,
        op: async () => {
          const region = REGIONS[Math.floor(joinRng1() * REGIONS.length)]!;
          const res = await db.execute(
            `SELECT o.id, o.total, u.region FROM "users" u INNER JOIN "orders" o ON o.user_id = u.id WHERE u.region = ? LIMIT 100`,
            [region],
          );
          assert(res.length === 100, `2-way join region=${region} expected 100, got ${res.length}`);
        },
        rowsProcessed: joinOps * 100,
      }),
    );

    // Full 2-way join + GROUP BY region verified against exact row count
    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "join_2way_full_group_by_region",
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const res = await db.execute(
            `SELECT u.region, COUNT(*) AS cnt FROM "orders" o INNER JOIN "users" u ON o.user_id = u.id GROUP BY u.region`,
          );
          assert(res.length === REGIONS.length, `expected ${REGIONS.length} regions, got ${res.length}`);
          const total = res.reduce((acc, r) => acc + Number((r as Record<string, unknown>).cnt), 0);
          assert(total === orderCount, `full join GROUP BY region sum=${total} != ${orderCount}`);
          return { ops: 1, rowsProcessed: total };
        },
      }),
    );

    // 3-way JOIN: order_items INNER JOIN orders INNER JOIN products (filtered by order_id)
    const joinRng2 = createRng(9002);
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "join_3way_items_orders_products",
        db,
        dbPath,
        datasetRows: orderCount * scale.itemsPerOrder,
        workers: 1,
        ops: joinOps,
        durability,
        op: async () => {
          const oid = Math.floor(joinRng2() * orderCount);
          const res = await db.execute(
            `SELECT oi.id, o.ref, p.sku, oi.qty FROM "orders" o INNER JOIN "order_items" oi ON oi.order_id = o.id INNER JOIN "products" p ON oi.product_id = p.id WHERE o.id = ?`,
            [oid],
          );
          assert(res.length === scale.itemsPerOrder, `3-way join order=${oid} expected ${scale.itemsPerOrder}, got ${res.length}`);
        },
        rowsProcessed: joinOps * scale.itemsPerOrder,
      }),
    );

    // ── 5. API layer comparison on identical query ────────────────────────
    const apiOps = scaleOps(1_000, scale, 100);
    const apiRng = () => {
      const r = createRng(10001);
      return () => Math.floor(r() * userCount);
    };

    const pickApiUser1 = apiRng();
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "api_builder_select_user_orders",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: apiOps,
        durability,
        op: async () => {
          const uid = pickApiUser1();
          const rows = await db.select().from(orders).where(eq(orders.userId, uid));
          assert(rows.length >= expectedMinPerUser, `builder API mismatch for uid=${uid}`);
        },
        rowsProcessed: apiOps * Math.round(ordersPerUser),
      }),
    );

    const pickApiUser2 = apiRng();
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "api_relational_findmany_with_users",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: apiOps,
        durability,
        op: async () => {
          const uid = pickApiUser2();
          const rows = await db.query.orders.findMany({
            where: eq(orders.userId, uid),
            with: { users: true },
          });
          assert(rows.length >= expectedMinPerUser, `relational API mismatch for uid=${uid}`);
        },
        rowsProcessed: apiOps * Math.round(ordersPerUser),
      }),
    );

    const pickApiUser3 = apiRng();
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "api_tagged_sql_user_orders",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: apiOps,
        durability,
        op: async () => {
          const uid = pickApiUser3();
          const res = await db.sql`SELECT * FROM "orders" WHERE user_id = ${uid}`;
          assert(res.length >= expectedMinPerUser, `tagged sql mismatch for uid=${uid}`);
        },
        rowsProcessed: apiOps * Math.round(ordersPerUser),
      }),
    );

    const pickApiUser4 = apiRng();
    record(
      ctx,
      await runConcurrent({
        suite: SUITE,
        scenario: "api_raw_execute_user_orders",
        db,
        dbPath,
        datasetRows: orderCount,
        workers: 1,
        ops: apiOps,
        durability,
        op: async () => {
          const uid = pickApiUser4();
          const res = await db.execute(`SELECT * FROM "orders" WHERE user_id = ?`, [uid]);
          assert(res.length >= expectedMinPerUser, `raw execute mismatch for uid=${uid}`);
        },
        rowsProcessed: apiOps * Math.round(ordersPerUser),
      }),
    );

    // ── 6. Analytical aggregations on full large dataset ──────────────────
    const expectedSum = expectedOrderTotalSum(orderCount);
    const expectedAvg = expectedSum / orderCount;
    const expectedMax = orderCount >= 1000 ? 500 : orderCount * 0.5;

    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "agg_full_summary_stats",
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const rows = await db
            .select({
              cnt: count(),
              s: sum(orders.total),
              a: avg(orders.total),
              mn: min(orders.total),
              mx: max(orders.total),
            })
            .from(orders);
          assert(rows.length === 1, "summary agg returned != 1 row");
          const row = rows[0]!;
          assert(Number(row.cnt) === orderCount, `COUNT(*) ${row.cnt} != ${orderCount}`);
          assert(Math.abs(Number(row.s) - expectedSum) < 1e-2, `SUM ${row.s} != ${expectedSum}`);
          assert(Math.abs(Number(row.a) - expectedAvg) < 1e-2, `AVG ${row.a} != ${expectedAvg}`);
          assert(Number(row.mn) === 0.5, `MIN ${row.mn} != 0.5`);
          assert(Number(row.mx) === expectedMax, `MAX ${row.mx} != ${expectedMax}`);
          return { ops: 1, rowsProcessed: orderCount };
        },
      }),
    );

    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "agg_group_by_status",
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const rows = await db
            .select({ status: orders.status, cnt: count() })
            .from(orders)
            .groupBy(orders.status);
          assert(rows.length === STATUSES.length, `GROUP BY status got ${rows.length} groups`);
          const total = rows.reduce((acc, r) => acc + Number(r.cnt), 0);
          assert(total === orderCount, `GROUP BY status sum=${total} != ${orderCount}`);
          return { ops: 1, rowsProcessed: orderCount };
        },
      }),
    );

    const havingK = Math.max(1, Math.floor(ordersPerUser) - 1);
    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: `agg_group_by_user_having_gt_${havingK}`,
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const res = await db.execute(
            `SELECT user_id, COUNT(*) AS cnt FROM "orders" GROUP BY user_id HAVING COUNT(*) > ?`,
            [havingK],
          );
          assert(res.length === userCount, `HAVING > ${havingK} expected ${userCount}, got ${res.length}`);
          return { ops: 1, rowsProcessed: orderCount };
        },
      }),
    );

    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "agg_count_distinct_user_id",
        db,
        dbPath,
        datasetRows: orderCount,
        durability,
        fn: async () => {
          const rows = await db.select({ distinctUsers: countDistinct(orders.userId) }).from(orders);
          assert(rows.length === 1, "COUNT(DISTINCT) returned != 1 row");
          const expectedDistinct = Math.min(orderCount, userCount);
          assert(
            Number(rows[0]!.distinctUsers) === expectedDistinct,
            `COUNT(DISTINCT user_id) ${rows[0]!.distinctUsers} != ${expectedDistinct}`,
          );
          return { ops: 1, rowsProcessed: orderCount };
        },
      }),
    );

    // ── 7. JSON & text filtering ──────────────────────────────────────────
    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "filter_json_get_users_country",
        db,
        dbPath,
        datasetRows: userCount,
        durability,
        fn: async () => {
          const target = REGIONS[0];
          const rows = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(jsonGet(users.meta, "$.country"), target));
          const expected = Math.ceil(userCount / REGIONS.length);
          assert(rows.length === expected, `jsonGet country=${target} expected ${expected}, got ${rows.length}`);
          return { ops: 1, rowsProcessed: userCount };
        },
      }),
    );

    record(
      ctx,
      await runTimedPhase({
        suite: SUITE,
        scenario: "filter_like_prefix_products_sku",
        db,
        dbPath,
        datasetRows: productCount,
        durability,
        fn: async () => {
          const rows = await db
            .select({ id: products.id })
            .from(products)
            .where(like(products.sku, "SKU-00001%"));
          assert(rows.length > 0 && rows.length <= 100, `LIKE SKU prefix returned unexpected ${rows.length}`);
          return { ops: 1, rowsProcessed: productCount };
        },
      }),
    );

    // Silence unused import lint if CATEGORIES isn't needed directly
    void CATEGORIES;
    void totalRows;
    void sql;
    void orderItems;
  } finally {
    if (ctx.keepDb) {
      await handle.closeOnly();
    } else {
      await handle.closeAndRemove();
    }
  }
}
