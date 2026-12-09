import { applyVerification } from "@/lib/escrow";
import { isValidWebhookSignature, verifyTransaction } from "@/lib/paystack";
import { getOrder, withOrderLock } from "@/lib/store";

export const runtime = "nodejs";

// Paystack -> us. Marks an order paid even if the buyer never comes back to
// the chat to say "I've paid". We re-verify with Paystack rather than trusting
// the webhook body, and always answer 200 quickly so Paystack doesn't retry
// events we've deliberately ignored.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!isValidWebhookSignature(raw, req.headers.get("x-paystack-signature"))) {
    console.warn(JSON.stringify({ webhook: "rejected", reason: "bad signature" }));
    return new Response("invalid signature", { status: 401 });
  }
  const evt = JSON.parse(raw) as { event: string; data: { reference: string; metadata?: { order_id?: string } } };
  if (evt.event !== "charge.success") return Response.json({ ignored: evt.event });

  const orderId = evt.data.metadata?.order_id ?? evt.data.reference.replace(/-P\d+$/, "");
  const order = await getOrder(orderId);
  if (!order) return Response.json({ ignored: "unknown order" });

  const v = await verifyTransaction(evt.data.reference);
  if (!v.ok) {
    // Let Paystack retry later.
    console.error(JSON.stringify({ webhook: "verify_failed", orderId, error: v.message }));
    return new Response("verify failed", { status: 502 });
  }
  const res = await withOrderLock(order.id, async () => applyVerification((await getOrder(order.id)) ?? order, v.data, "webhook"));
  console.log(JSON.stringify({ webhook: "charge.success", orderId, result: res === "locked" ? "locked" : res.order?.status }));
  return Response.json({ ok: true });
}
