// Shared 5-table relational + BLOB benchmark schema for WaveDB large-scale benchmarks.

import {
  blob,
  index,
  int,
  json,
  real,
  table,
  text,
  timestamp,
  uniqueIndex,
} from "../../../packages/wavedb/src/index.ts";

export const STATUSES = ["new", "paid", "shipped", "delivered", "cancelled"] as const;
export type OrderStatus = (typeof STATUSES)[number];

export const REGIONS = [
  "us-east",
  "us-west",
  "eu-west",
  "eu-central",
  "ap-south",
  "ap-northeast",
  "ap-southeast",
  "sa-east",
  "ca-central",
  "me-central",
] as const;
export type Region = (typeof REGIONS)[number];

export const TIERS = ["free", "pro", "enterprise"] as const;
export type UserTier = (typeof TIERS)[number];

export const CATEGORIES = [
  "electronics",
  "apparel",
  "home",
  "books",
  "sports",
  "beauty",
  "toys",
  "automotive",
  "grocery",
  "office",
] as const;
export type ProductCategory = (typeof CATEGORIES)[number];

export const users = table("users", {
  id: int().primaryKey(),
  email: text().notNull().unique(),
  name: text().notNull(),
  region: text().notNull().index(),
  tier: text().notNull().index(),
  balance: real().notNull(),
  createdAt: timestamp("created_at").notNull(),
  meta: json<{ country: string; score: number; flags: string[] }>(),
});

export const products = table("products", {
  id: int().primaryKey(),
  sku: text().notNull().unique(),
  category: text().notNull().index(),
  price: real().notNull(),
  stock: int().notNull(),
  attributes: json<{ weight: number; tags: string[] }>(),
});

export const orders = table(
  "orders",
  {
    id: int().primaryKey(),
    userId: int("user_id")
      .notNull()
      .references(() => users.id)
      .index(),
    status: text().notNull().index(),
    total: real().notNull(),
    createdAt: timestamp("created_at").notNull(),
    ref: text().notNull(),
  },
  (t) => ({
    indexes: [
      uniqueIndex("orders_ref_uniq").on(t.ref),
      index("orders_user_created_idx").on(t.userId, t.createdAt),
      index("orders_status_created_idx").on(t.status, t.createdAt),
    ],
  }),
);

export const orderItems = table("order_items", {
  id: int().primaryKey(),
  orderId: int("order_id")
    .notNull()
    .references(() => orders.id)
    .index(),
  productId: int("product_id")
    .notNull()
    .references(() => products.id)
    .index(),
  qty: int().notNull(),
  unitPrice: real("unit_price").notNull(),
});

export const events = table("events", {
  id: int().primaryKey(),
  userId: int("user_id").notNull().index(),
  kind: text().notNull().index(),
  ts: timestamp().notNull(),
  payload: text().notNull(),
});

export const blobItems = table("blob_items", {
  id: int().primaryKey(),
  kind: text().notNull().index(),
  data: blob().notNull(),
});

export const largeSchema = {
  users,
  products,
  orders,
  orderItems,
  events,
};

export type LargeSchema = typeof largeSchema;
