// Escrow order logic shared by the MCP tools, the Paystack webhook and the
// seller page. Every function returns a plain-English `message` written for
// the agent to relay, plus a compact order view. Nothing here throws for
// expected failures (bad input, Paystack errors); those come back as ok:false.

import { randomBytes, createHash } from "node:crypto";
import { DELIVERY_DAYS, DELIVERY_FEES, findProduct, naira, type DeliveryZone } from "./catalog";
import { initializeTransaction, refundTransaction, verifyTransaction, type VerifyData } from "./paystack";
import { getOrder, listBuyerOrders, saveOrder, withOrderLock } from "./store";
import type { Order, OrderItem, OrderStatus } from "./types";

export type Result = { ok: boolean; message: string; order?: OrderView; orders?: OrderView[]; payment_url?: string };

export type OrderView = {
  order_id: string;
  status: OrderStatus;
  status_meaning: string;
  items: string[];
  delivery: string;
  total: string;
  payment_url?: string;
  next_step: string;
};

const STATUS_MEANING: Record<OrderStatus, string> = {
  awaiting_payment: "Order created, waiting for the buyer to pay with the Paystack link.",
  payment_failed: "The last payment attempt failed. The buyer can retry with a new link.",
  paid_held: "Paid. The money is held safely and is NOT with the seller yet. Seller has been told to ship.",
  shipped: "The seller has dispatched the order. Money is still held until the buyer confirms delivery.",
  released: "The buyer confirmed delivery, so the money has been released to the seller. Order complete.",
  disputed: "The buyer reported a problem. The money stays held while a human from the shop reviews it.",
  refunded: "Cancelled after payment. A refund was issued to the buyer's original payment method.",
  cancelled: "Cancelled before payment. Nothing was charged.",
};

const NEXT_STEP: Record<OrderStatus, string> = {
  awaiting_payment: "Ask the buyer to pay with the link, then call check_payment when they say they've paid.",
  payment_failed: "Offer retry_payment to send a fresh link.",
  paid_held: "Tell the buyer the seller will ship within 24 hours. Nothing else to do until it ships.",
  shipped: "When the buyer says it arrived and they're happy, call confirm_delivery. If there's a problem, call open_dispute.",
  released: "Nothing. Thank the buyer.",
  disputed: "Escalate to a human at the shop. Do not promise a refund or an outcome.",
  refunded: "Nothing. Refunds take 3–10 working days to reach the buyer's bank.",
  cancelled: "Nothing.",
};

function view(o: Order): OrderView {
  return {
    order_id: o.id,
    status: o.status,
    status_meaning: STATUS_MEANING[o.status],
    items: o.items.map((i) => `${i.qty} × ${i.name} (${i.size}) @ ${naira(i.unitPrice)}`),
    delivery: `${o.deliveryZone.replace("_", " ")} – ${naira(o.deliveryFee)}, ${DELIVERY_DAYS[o.deliveryZone]}${
      o.trackingNote ? `. Dispatch note: ${o.trackingNote}` : ""
    }`,
    total: naira(o.total),
    payment_url: o.status === "awaiting_payment" ? o.paymentUrl : undefined,
    next_step: NEXT_STEP[o.status],
  };
}

function baseUrl(): string {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}

function newOrderId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I, easy to read aloud
  const bytes = randomBytes(6);
  return "TC-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function event(o: Order, type: string, note?: string) {
  o.events.push({ at: new Date().toISOString(), type, note });
}

async function loadOwned(buyerId: string, orderId: string): Promise<Order | Result> {
  const order = await getOrder(orderId);
  // Same answer for "doesn't exist" and "belongs to someone else", so one
  // buyer can never probe another buyer's orders.
  if (!order || order.buyerId !== buyerId) {
    return { ok: false, message: `I couldn't find order ${orderId} for this chat. Call get_orders to see this buyer's orders.` };
  }
  return order;
}
const isResult = (x: Order | Result): x is Result => "ok" in x;

// ---------------------------------------------------------------------------

export async function createOrder(input: {
  buyerId: string;
  buyerName: string;
  buyerEmail?: string;
  items: { sku: string; size: string; qty: number }[];
  deliveryZone: DeliveryZone;
  address: string;
}): Promise<Result> {
  if (input.items.length === 0) return { ok: false, message: "The order has no items." };

  const items: OrderItem[] = [];
  const problems: string[] = [];
  for (const line of input.items) {
    const p = findProduct(line.sku);
    if (!p) {
      problems.push(`"${line.sku}" is not a product we sell. Use list_products for valid SKUs.`);
      continue;
    }
    const size = line.size.trim().toUpperCase();
    const sizes = Object.keys(p.stock);
    if (!(size in p.stock)) {
      problems.push(`${p.name} comes in ${sizes.join(", ")}, not "${line.size}".`);
      continue;
    }
    if (p.stock[size] < line.qty) {
      const inStock = sizes.filter((s) => p.stock[s] > 0);
      problems.push(
        p.stock[size] === 0
          ? `${p.name} in ${size} is sold out. Available sizes: ${inStock.join(", ") || "none"}.`
          : `Only ${p.stock[size]} of ${p.name} in ${size} left.`,
      );
      continue;
    }
    items.push({ sku: p.sku, name: p.name, size, qty: line.qty, unitPrice: p.price });
  }
  if (problems.length) return { ok: false, message: `Order not created. ${problems.join(" ")}` };

  // Idempotency: if the model calls create_order twice for the same basket
  // (retries, double "yes"), hand back the open order instead of a duplicate.
  const basketKey = JSON.stringify([input.deliveryZone, items.map((i) => [i.sku, i.size, i.qty]).sort()]);
  const recent = await listBuyerOrders(input.buyerId, 3);
  const dup = recent.find(
    (o) =>
      o.status === "awaiting_payment" &&
      Date.now() - Date.parse(o.createdAt) < 30 * 60_000 &&
      JSON.stringify([o.deliveryZone, o.items.map((i) => [i.sku, i.size, i.qty]).sort()]) === basketKey,
  );
  if (dup) {
    return {
      ok: true,
      message: `This buyer already has an open order for the same items (${dup.id}). Reuse its payment link instead of creating a new order.`,
      order: view(dup),
      payment_url: dup.paymentUrl,
    };
  }

  const subtotal = items.reduce((s, i) => s + i.unitPrice * i.qty, 0);
  const deliveryFee = DELIVERY_FEES[input.deliveryZone];
  const now = new Date().toISOString();
  const id = newOrderId();
  const email =
    input.buyerEmail?.trim() ||
    `buyer-${createHash("sha256").update(input.buyerId).digest("hex").slice(0, 12)}@example.com`;

  const order: Order = {
    id,
    buyerId: input.buyerId,
    buyerName: input.buyerName.trim(),
    buyerEmail: email,
    items,
    deliveryZone: input.deliveryZone,
    address: input.address.trim(),
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
    status: "awaiting_payment",
    paymentAttempt: 1,
    paystackReference: `${id}-P1`,
    paymentUrl: "",
    events: [],
    createdAt: now,
    updatedAt: now,
  };

  const init = await initializeTransaction({
    email,
    amount: order.total,
    reference: order.paystackReference,
    callbackUrl: `${baseUrl()}/paid`,
    metadata: { order_id: id, buyer_id: input.buyerId, shop: "Tolu's Closet (test)" },
  });
  if (!init.ok) {
    // Don't save an order the buyer can't pay for.
    return {
      ok: false,
      message:
        init.kind === "config"
          ? `Payments are not set up on the server (${init.message}). Apologise and tell the buyer a person from the shop will follow up.`
          : `I couldn't create a payment link (${init.message}). Nothing was charged. Ask the buyer to try again in a minute.`,
    };
  }
  order.paymentUrl = init.data.authorization_url;
  event(order, "created", `total ${naira(order.total)}`);
  await saveOrder(order, true);

  return {
    ok: true,
    message: `Order ${id} created. Send the buyer the payment link and explain that the money is held safely until they confirm delivery.`,
    order: view(order),
    payment_url: order.paymentUrl,
  };
}

/** Apply a Paystack verification result to an order. Used by check_payment and the webhook. */
export async function applyVerification(order: Order, v: VerifyData, source: "tool" | "webhook" | "callback"): Promise<Result> {
  if (order.status !== "awaiting_payment" && order.status !== "payment_failed") {
    return { ok: true, message: `Order ${order.id} is already ${order.status}.`, order: view(order) };
  }
  if (v.reference !== order.paystackReference) {
    return { ok: false, message: "That payment belongs to an older link for this order. Ignored.", order: view(order) };
  }
  switch (v.status) {
    case "success": {
      // Never trust "success" alone: the amount and currency must match.
      if (v.amount !== order.total || v.currency !== "NGN") {
        event(order, "amount_mismatch", `paid ${v.amount} ${v.currency}, expected ${order.total} NGN`);
        order.status = "disputed";
        order.dispute = { reason: "Paid amount did not match the order total", at: new Date().toISOString() };
        await saveOrder(order);
        return {
          ok: false,
          message: `Paystack reports a payment, but for ${naira(v.amount)} instead of ${naira(order.total)}. The order is on hold for a human to review. Tell the buyer someone from the shop will contact them.`,
          order: view(order),
        };
      }
      order.status = "paid_held";
      order.paidAt = v.paid_at ?? new Date().toISOString();
      event(order, "paid", `via ${source}, channel ${v.channel}`);
      await saveOrder(order);
      return {
        ok: true,
        message: `Payment of ${naira(order.total)} confirmed for ${order.id}. The money is held in escrow, not with the seller yet. The seller has been told to ship.`,
        order: view(order),
      };
    }
    case "failed":
    case "reversed": {
      order.status = "payment_failed";
      event(order, "payment_failed", v.gateway_response);
      await saveOrder(order);
      return {
        ok: false,
        message: `The payment did not go through (Paystack says: "${v.gateway_response}"). Nothing was charged. Offer a fresh link with retry_payment.`,
        order: view(order),
      };
    }
    case "abandoned":
      return {
        ok: false,
        message: "Paystack has no completed payment for this order yet. The buyer may not have finished checkout. Re-share the same link.",
        order: view(order),
      };
    default:
      return {
        ok: false,
        message: `The payment is still ${v.status} at Paystack. Ask the buyer to wait a minute, then check again.`,
        order: view(order),
      };
  }
}

export async function checkPayment(buyerId: string, orderId: string): Promise<Result> {
  const found = await loadOwned(buyerId, orderId);
  if (isResult(found)) return found;
  if (found.status !== "awaiting_payment" && found.status !== "payment_failed") {
    return { ok: true, message: `Order ${found.id} is ${found.status}. ${STATUS_MEANING[found.status]}`, order: view(found) };
  }
  const v = await verifyTransaction(found.paystackReference);
  if (!v.ok) {
    return {
      ok: false,
      message:
        v.kind === "api" && v.status === 400
          ? "Paystack has no payment for this order yet. The buyer may not have opened the link. Re-share it."
          : `I couldn't reach Paystack to check (${v.message}). Do NOT tell the buyer they've paid or not paid. Ask them to give it a minute, then check again.`,
      order: view(found),
    };
  }
  const res = await withOrderLock(found.id, async () => {
    const fresh = (await getOrder(found.id)) ?? found; // webhook may have updated it meanwhile
    return applyVerification(fresh, v.data, "tool");
  });
  return res === "locked" ? { ok: false, message: "This order is being updated right now. Check again in a few seconds." } : res;
}

export async function retryPayment(buyerId: string, orderId: string): Promise<Result> {
  const order = await loadOwned(buyerId, orderId);
  if (isResult(order)) return order;
  if (order.status !== "payment_failed" && order.status !== "awaiting_payment") {
    return { ok: false, message: `Order ${order.id} is ${order.status}, so it doesn't need a new payment link.`, order: view(order) };
  }
  // Make sure the old link didn't actually succeed before issuing a new one.
  const prior = await verifyTransaction(order.paystackReference);
  if (prior.ok && prior.data.status === "success") return applyVerification(order, prior.data, "tool");

  const attempt = order.paymentAttempt + 1;
  const reference = `${order.id}-P${attempt}`;
  const init = await initializeTransaction({
    email: order.buyerEmail,
    amount: order.total,
    reference,
    callbackUrl: `${baseUrl()}/paid`,
    metadata: { order_id: order.id, buyer_id: order.buyerId, attempt },
  });
  if (!init.ok) return { ok: false, message: `I couldn't create a new payment link (${init.message}). Try again shortly.`, order: view(order) };
  order.paymentAttempt = attempt;
  order.paystackReference = reference;
  order.paymentUrl = init.data.authorization_url;
  order.status = "awaiting_payment";
  event(order, "retry_link", reference);
  await saveOrder(order);
  return { ok: true, message: `New payment link for ${order.id}. The old link no longer counts.`, order: view(order), payment_url: order.paymentUrl };
}

export async function getOrders(buyerId: string, orderId?: string): Promise<Result> {
  if (orderId) {
    const o = await loadOwned(buyerId, orderId);
    if (isResult(o)) return o;
    return { ok: true, message: STATUS_MEANING[o.status], order: view(o) };
  }
  const orders = await listBuyerOrders(buyerId, 5);
  if (orders.length === 0) return { ok: true, message: "This buyer has no orders yet.", orders: [] };
  return { ok: true, message: `${orders.length} most recent order(s), newest first.`, orders: orders.map(view) };
}

export async function confirmDelivery(buyerId: string, orderId: string): Promise<Result> {
  const order = await loadOwned(buyerId, orderId);
  if (isResult(order)) return order;
  if (order.status === "paid_held") {
    return {
      ok: false,
      message: `Order ${order.id} hasn't been marked as shipped by the seller yet, so it can't be confirmed as delivered. If the buyer has it in hand, escalate to a human to check.`,
      order: view(order),
    };
  }
  if (order.status !== "shipped") {
    return { ok: false, message: `Order ${order.id} is ${order.status}; only shipped orders can be confirmed.`, order: view(order) };
  }
  order.status = "released";
  order.releasedAt = new Date().toISOString();
  // Test mode: the release is recorded in our ledger. In production this is
  // where a Paystack Transfer (or subaccount settlement) to the seller goes.
  event(order, "released", `${naira(order.total - order.deliveryFee)} to seller, ${naira(order.deliveryFee)} to rider`);
  await saveOrder(order);
  return { ok: true, message: `Delivery confirmed. ${naira(order.total)} released to Tolu's Closet. Order ${order.id} is complete.`, order: view(order) };
}

export async function openDispute(buyerId: string, orderId: string, reason: string): Promise<Result> {
  const order = await loadOwned(buyerId, orderId);
  if (isResult(order)) return order;
  if (order.status !== "paid_held" && order.status !== "shipped") {
    return { ok: false, message: `Order ${order.id} is ${order.status}; disputes are only for paid orders that haven't been released.`, order: view(order) };
  }
  order.status = "disputed";
  order.dispute = { reason: reason.trim(), at: new Date().toISOString() };
  event(order, "disputed", reason);
  await saveOrder(order);
  return {
    ok: true,
    message: `Dispute opened for ${order.id}. The ${naira(order.total)} stays held, and the seller can't receive it until this is resolved. Escalate to a human now.`,
    order: view(order),
  };
}

export async function cancelOrder(buyerId: string, orderId: string): Promise<Result> {
  const order = await loadOwned(buyerId, orderId);
  if (isResult(order)) return order;
  if (order.status === "awaiting_payment" || order.status === "payment_failed") {
    // Guard against "cancel" racing a payment that just went through.
    const v = await verifyTransaction(order.paystackReference);
    if (v.ok && v.data.status === "success") {
      const applied = await applyVerification(order, v.data, "tool");
      if (applied.order?.status === "paid_held") return cancelOrder(buyerId, orderId); // now refund it
      return applied;
    }
    order.status = "cancelled";
    event(order, "cancelled", "before payment");
    await saveOrder(order);
    return { ok: true, message: `Order ${order.id} cancelled. Nothing was charged.`, order: view(order) };
  }
  if (order.status === "paid_held") {
    const r = await refundTransaction(order.paystackReference);
    if (!r.ok) {
      return {
        ok: false,
        message: `I couldn't start the refund (${r.message}). The money is still held safely. Escalate to a human to refund manually.`,
        order: view(order),
      };
    }
    order.status = "refunded";
    event(order, "refunded", r.data.status);
    await saveOrder(order);
    return { ok: true, message: `Order ${order.id} cancelled and ${naira(order.total)} refunded via Paystack. Refunds take 3–10 working days.`, order: view(order) };
  }
  return {
    ok: false,
    message: `Order ${order.id} is ${order.status} and can't be cancelled in chat. ${order.status === "shipped" ? "If something is wrong, use open_dispute." : ""}`,
    order: view(order),
  };
}

// Seller-side action (from the seller page, not the buyer chat).
export async function markShipped(orderId: string, note: string): Promise<Result> {
  const order = await getOrder(orderId);
  if (!order) return { ok: false, message: "No such order." };
  if (order.status !== "paid_held") return { ok: false, message: `Order is ${order.status}; only paid orders can be shipped.` };
  order.status = "shipped";
  order.shippedAt = new Date().toISOString();
  order.trackingNote = note.trim() || undefined;
  event(order, "shipped", note);
  await saveOrder(order);
  return { ok: true, message: `Order ${order.id} marked as shipped.`, order: view(order) };
}
