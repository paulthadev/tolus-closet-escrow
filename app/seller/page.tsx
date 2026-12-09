import { listAllOrders, storeKind } from "@/lib/store";
import { naira } from "@/lib/catalog";

export const dynamic = "force-dynamic";

const COLORS: Record<string, string> = {
  awaiting_payment: "#999", payment_failed: "#c0392b", paid_held: "#d68910", shipped: "#2471a3",
  released: "#1e8449", disputed: "#c0392b", refunded: "#7d3c98", cancelled: "#999",
};

// Seller's view: what's paid and held, what to ship, what's been released.
export default async function Seller({ searchParams }: { searchParams: Promise<{ key?: string; msg?: string }> }) {
  const { key, msg } = await searchParams;
  if (!process.env.SELLER_KEY || key !== process.env.SELLER_KEY) {
    return <main><h1>Seller view</h1><p>Add <code>?key=…</code> to the URL.</p></main>;
  }
  const orders = await listAllOrders();
  const held = orders.filter((o) => o.status === "paid_held" || o.status === "shipped" || o.status === "disputed").reduce((s, o) => s + o.total, 0);
  const released = orders.filter((o) => o.status === "released").reduce((s, o) => s + o.total, 0);

  return (
    <main>
      <h1>Tolu&apos;s Closet – orders</h1>
      <p>Held in escrow: <b>{naira(held)}</b> · Released to you: <b>{naira(released)}</b> <span style={{ color: "#888", fontSize: 12 }}>(store: {storeKind}, test mode)</span></p>
      {msg && <p style={{ background: "#eef6ee", padding: 8 }}>{msg}</p>}
      {orders.length === 0 && <p>No orders yet.</p>}
      {orders.map((o) => (
        <section key={o.id} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 12, margin: "12px 0" }}>
          <b>{o.id}</b> · {o.buyerName} ·{" "}
          <span style={{ color: COLORS[o.status], fontWeight: 600 }}>{o.status.replace("_", " ")}</span> · {naira(o.total)}
          <div style={{ fontSize: 14 }}>{o.items.map((i) => `${i.qty}× ${i.name} (${i.size})`).join(", ")}</div>
          <div style={{ fontSize: 14, color: "#555" }}>{o.address} ({o.deliveryZone.replace("_", " ")})</div>
          {o.dispute && <div style={{ fontSize: 14, color: "#c0392b" }}>Dispute: {o.dispute.reason}</div>}
          {o.status === "paid_held" && (
            <form method="POST" action="/api/seller/ship" style={{ marginTop: 8 }}>
              <input type="hidden" name="key" value={key} />
              <input type="hidden" name="order_id" value={o.id} />
              <input name="note" placeholder="Rider / tracking note" style={{ padding: 4, marginRight: 8 }} />
              <button type="submit">Mark shipped</button>
            </form>
          )}
        </section>
      ))}
    </main>
  );
}
