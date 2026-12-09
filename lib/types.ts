import type { DeliveryZone } from "./catalog";

export type OrderStatus =
  | "awaiting_payment" // order created, Paystack link sent
  | "payment_failed" // Paystack reported a failed charge; buyer can retry
  | "paid_held" // payment verified; money held in escrow, seller told to ship
  | "shipped" // seller has dispatched; waiting for buyer to confirm delivery
  | "released" // buyer confirmed delivery; money released to seller
  | "disputed" // buyer reported a problem; money stays held, human takes over
  | "refunded" // cancelled after payment, refund issued through Paystack
  | "cancelled"; // cancelled before payment

export type OrderItem = { sku: string; name: string; size: string; qty: number; unitPrice: number };

export type OrderEvent = { at: string; type: string; note?: string };

export type Order = {
  id: string;
  buyerId: string; // WhatsApp sender id, bound by Chord ({{chord.sender_id}})
  buyerName: string;
  buyerEmail: string; // Paystack requires an email; we synthesise one if the buyer has none
  items: OrderItem[];
  deliveryZone: DeliveryZone;
  address: string;
  subtotal: number; // kobo
  deliveryFee: number; // kobo
  total: number; // kobo
  status: OrderStatus;
  paymentAttempt: number;
  paystackReference: string;
  paymentUrl: string;
  paidAt?: string;
  shippedAt?: string;
  trackingNote?: string;
  releasedAt?: string;
  dispute?: { reason: string; at: string };
  events: OrderEvent[];
  createdAt: string;
  updatedAt: string;
};
