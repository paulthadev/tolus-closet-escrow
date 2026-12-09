// Smoke test the MCP server the way Chord calls it (Streamable HTTP, JSON-RPC
// over POST, bearer auth). Exercises the escrow flow without using Chord credits.
//
//   MCP_URL=http://localhost:3000/api/mcp MCP_TOKEN=... npm run smoke
//   add FLOW=1 to create a real Paystack test order and walk it through
//   (needs PAYSTACK_SECRET_KEY on the server and you to pay the test link).

const url = process.env.MCP_URL ?? "http://localhost:3000/api/mcp";
const token = process.env.MCP_TOKEN ?? "";
const buyer = process.env.BUYER_ID ?? "2348000000001";
let id = 0;

async function rpc(method: string, params: unknown = {}, auth = true) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const text = await res.text();
  // Responses may come back as SSE ("data: {...}") or plain JSON.
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  let body: any;
  try {
    body = JSON.parse(line ? line.slice(6) : text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function tool(name: string, args: Record<string, unknown>) {
  const r = await rpc("tools/call", { name, arguments: args });
  const t = r.body?.result?.content?.[0]?.text;
  const parsed = (() => { try { return JSON.parse(t); } catch { return t; } })();
  console.log(`\n▶ ${name}`, JSON.stringify(args), `\n  HTTP ${r.status}`, r.body?.result?.isError ? "(isError)" : "");
  console.log("  ", typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2).split("\n").join("\n   "));
  return parsed;
}

const unauth = await rpc("tools/list", {}, false);
console.log("no token →", unauth.status, unauth.status === 401 ? "✓ rejected" : "✗ EXPECTED 401");

const init = await rpc("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "smoke", version: "0" },
});
console.log("initialize →", init.status, init.body?.result?.serverInfo ?? init.body);

const list = await rpc("tools/list");
console.log("tools →", list.status, list.body?.result?.tools?.map((t: any) => t.name) ?? list.body);

await tool("list_products", { query: "adire" });
await tool("create_order", {
  buyer_id: buyer,
  buyer_name: "Test Buyer",
  items: [{ sku: "ADIRE-SET", size: "M", qty: 1 }], // M is sold out
  delivery_zone: "lagos_mainland",
  address: "12 Herbert Macaulay Way, Yaba",
});
await tool("get_orders", { buyer_id: buyer, order_id: "TC-ZZZZZZ" });

if (process.env.FLOW) {
  const created = await tool("create_order", {
    buyer_id: buyer,
    buyer_name: "Test Buyer",
    items: [{ sku: "ANK-WRAP", size: "M", qty: 1 }],
    delivery_zone: "lagos_mainland",
    address: "12 Herbert Macaulay Way, Yaba, Lagos",
  });
  const orderId = created?.order?.order_id;
  await tool("check_payment", { buyer_id: buyer, order_id: orderId }); // not paid yet
  await tool("check_payment", { buyer_id: "2348099999999", order_id: orderId }); // someone else's order
  console.log(`\nPay with a Paystack test card at:\n  ${created?.payment_url}\nthen run: check_payment for ${orderId}`);
}
