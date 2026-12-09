import { applyVerification } from "@/lib/escrow";
import { verifyTransaction } from "@/lib/paystack";
import { getOrder, withOrderLock } from "@/lib/store";
import { naira } from "@/lib/catalog";

export const dynamic = "force-dynamic";

// Paystack redirects the buyer here after checkout. We verify server-side so
// the order is marked paid even before the buyer returns to WhatsApp.
export default async function Paid({ searchParams }: { searchParams: Promise<{ reference?: string; trxref?: string }> }) {
  const sp = await searchParams;
  const reference = sp.reference ?? sp.trxref;
  if (!reference) return <Shell title="No payment reference" body="Go back to WhatsApp and message Tolu's Closet." />;

  const order = await getOrder(reference.replace(/-P\d+$/, ""));
  const v = await verifyTransaction(reference);
  if (!order || !v.ok) {
    return <Shell title="We're checking your payment" body="Go back to WhatsApp and say “I've paid”. We'll confirm it there." />;
  }
  const res = await withOrderLock(order.id, async () => applyVerification((await getOrder(order.id)) ?? order, v.data, "callback"));
  const status = res === "locked" ? null : res.order?.status;

  if (status === "paid_held") {
    return (
      <Shell
        title={`Payment received – ${naira(order.total)}`}
        body={`Order ${order.id}. Your money is held safely and only goes to Tolu's Closet after you confirm delivery. Go back to WhatsApp to continue.`}
      />
    );
  }
  return <Shell title="Payment not completed" body="Go back to WhatsApp. We can send you a fresh payment link." />;
}

function Shell({ title, body }: { title: string; body: string }) {
  return (
    <main>
      <h1>{title}</h1>
      <p>{body}</p>
      <p style={{ color: "#888", fontSize: 13 }}>Test mode. No real money moves.</p>
    </main>
  );
}
