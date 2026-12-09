import { markShipped } from "@/lib/escrow";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const form = await req.formData();
  const key = String(form.get("key") ?? "");
  if (!process.env.SELLER_KEY || key !== process.env.SELLER_KEY) return new Response("Unauthorized", { status: 401 });
  const res = await markShipped(String(form.get("order_id") ?? ""), String(form.get("note") ?? ""));
  const url = new URL("/seller", req.url);
  url.searchParams.set("key", key);
  url.searchParams.set("msg", res.message);
  return Response.redirect(url, 303);
}
