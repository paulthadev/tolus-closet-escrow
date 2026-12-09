import { Redis } from "@upstash/redis";

// Order storage. Uses Upstash Redis when configured (Vercel Marketplace sets
// KV_REST_API_URL / KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_URL / _TOKEN).
// Falls back to process memory for local development only: serverless
// instances do not share memory, so the fallback is not safe in production.

import type { Order } from "./types";

const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;

type Mem = { orders: Map<string, Order>; byBuyer: Map<string, string[]>; all: string[] };
const g = globalThis as unknown as { __tcMem?: Mem };
const mem: Mem = (g.__tcMem ??= { orders: new Map(), byBuyer: new Map(), all: [] });

export const storeKind = redis ? "redis" : "memory";

export async function getOrder(id: string): Promise<Order | null> {
  const key = id.trim().toUpperCase();
  if (redis) return (await redis.get<Order>(`order:${key}`)) ?? null;
  return mem.orders.get(key) ?? null;
}

export async function saveOrder(order: Order, isNew = false): Promise<void> {
  order.updatedAt = new Date().toISOString();
  if (redis) {
    const tx = redis.multi();
    tx.set(`order:${order.id}`, order);
    if (isNew) {
      tx.lpush(`buyer:${order.buyerId}`, order.id);
      tx.lpush("orders:all", order.id);
    }
    await tx.exec();
    return;
  }
  mem.orders.set(order.id, structuredClone(order));
  if (isNew) {
    mem.byBuyer.set(order.buyerId, [order.id, ...(mem.byBuyer.get(order.buyerId) ?? [])]);
    mem.all.unshift(order.id);
  }
}

export async function listBuyerOrders(buyerId: string, limit = 5): Promise<Order[]> {
  const ids = redis
    ? await redis.lrange<string>(`buyer:${buyerId}`, 0, limit - 1)
    : (mem.byBuyer.get(buyerId) ?? []).slice(0, limit);
  const orders = await Promise.all(ids.map(getOrder));
  return orders.filter((o): o is Order => o !== null);
}

export async function listAllOrders(limit = 50): Promise<Order[]> {
  const ids = redis ? await redis.lrange<string>("orders:all", 0, limit - 1) : mem.all.slice(0, limit);
  const orders = await Promise.all(ids.map(getOrder));
  return orders.filter((o): o is Order => o !== null);
}

/**
 * Short-lived lock so a webhook and a check_payment call can't both move the
 * same order at the same moment. Returns false if someone else holds it.
 */
export async function withOrderLock<T>(id: string, fn: () => Promise<T>): Promise<T | "locked"> {
  const key = `lock:order:${id}`;
  if (redis) {
    const ok = await redis.set(key, "1", { nx: true, ex: 15 });
    if (!ok) return "locked";
    try {
      return await fn();
    } finally {
      await redis.del(key);
    }
  }
  return fn();
}
