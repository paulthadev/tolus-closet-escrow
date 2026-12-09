import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { PRODUCTS, DELIVERY_FEES, DELIVERY_DAYS, naira } from "@/lib/catalog";
import {
  cancelOrder,
  checkPayment,
  confirmDelivery,
  createOrder,
  getOrders,
  openDispute,
  retryPayment,
  type Result,
} from "@/lib/escrow";

export const runtime = "nodejs";
export const maxDuration = 30;

// buyer_id is meant to be bound by Chord to {{chord.sender_id}} (argument
// binding), so the model never sees or chooses it. That is what stops one
// WhatsApp user from reading or releasing another user's order.
const buyerId = z
  .string()
  .min(3)
  .describe("The buyer's WhatsApp sender id. Supplied by the platform; never ask the buyer for it.");
const orderId = z.string().regex(/^TC-[A-Z0-9]{6}$/i, "Order ids look like TC-ABC234").describe("Order id, e.g. TC-ABC234");

function reply(toolName: string, result: Result) {
  console.log(JSON.stringify({ tool: toolName, ok: result.ok, status: result.order?.status, msg: result.message }));
  return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
}

async function guarded(toolName: string, fn: () => Promise<Result>) {
  try {
    return reply(toolName, await fn());
  } catch (err) {
    console.error(JSON.stringify({ tool: toolName, error: (err as Error).message, stack: (err as Error).stack }));
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: "Something went wrong on the shop's server. Nothing was charged or changed. Apologise and offer to have a person from the shop follow up.",
        },
      ],
    };
  }
}

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "list_products",
      {
        title: "List products",
        description:
          "Tolu's Closet catalogue with prices, sizes in stock and delivery fees. Always call this before quoting a price or saying something is available. Never guess prices or stock.",
        inputSchema: z.object({
          query: z.string().optional().describe("Optional word to filter by, e.g. 'dress' or 'adire'"),
        }),
      },
      async ({ query }) =>
        guarded("list_products", async () => {
          const q = query?.toLowerCase().trim();
          const matches = PRODUCTS.filter(
            (p) => !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q),
          );
          return {
            ok: true,
            message: matches.length ? `${matches.length} product(s).` : "No product matches that. Showing nothing; offer the full list.",
            products: matches.map((p) => ({
              sku: p.sku,
              name: p.name,
              description: p.description,
              price: naira(p.price),
              sizes_in_stock: Object.entries(p.stock).filter(([, n]) => n > 0).map(([s, n]) => `${s} (${n} left)`),
              sold_out_sizes: Object.entries(p.stock).filter(([, n]) => n === 0).map(([s]) => s),
            })),
            delivery: Object.fromEntries(
              Object.entries(DELIVERY_FEES).map(([zone, fee]) => [zone, `${naira(fee)}, ${DELIVERY_DAYS[zone as keyof typeof DELIVERY_DAYS]}`]),
            ),
          } as Result;
        }),
    );

    server.registerTool(
      "create_order",
      {
        title: "Create order and payment link",
        description:
          "Create an escrow order and a Paystack payment link. Only call after the buyer has confirmed the items, sizes, delivery zone and address. Returns payment_url to send to the buyer. Safe to call twice: an identical open order is reused, not duplicated.",
        inputSchema: z.object({
          buyer_id: buyerId,
          buyer_name: z.string().min(1).describe("Buyer's name for the delivery"),
          buyer_email: z.string().email().optional().describe("Optional. Only if the buyer volunteers it, for their Paystack receipt"),
          items: z
            .array(
              z.object({
                sku: z.string().describe("SKU from list_products"),
                size: z.string().describe("Size exactly as listed, e.g. M or ONE SIZE"),
                qty: z.number().int().min(1).max(10),
              }),
            )
            .min(1),
          delivery_zone: z.enum(["lagos_mainland", "lagos_island", "outside_lagos"]),
          address: z.string().min(8).describe("Full delivery address including area/landmark"),
        }),
      },
      async (a) =>
        guarded("create_order", () =>
          createOrder({
            buyerId: a.buyer_id,
            buyerName: a.buyer_name,
            buyerEmail: a.buyer_email,
            items: a.items,
            deliveryZone: a.delivery_zone,
            address: a.address,
          }),
        ),
    );

    server.registerTool(
      "check_payment",
      {
        title: "Check payment",
        description:
          "Ask Paystack whether the buyer has paid for an order. Call when the buyer says they've paid. Only tell the buyer payment is confirmed if this returns status paid_held.",
        inputSchema: z.object({ buyer_id: buyerId, order_id: orderId }),
      },
      async (a) => guarded("check_payment", () => checkPayment(a.buyer_id, a.order_id)),
    );

    server.registerTool(
      "retry_payment",
      {
        title: "New payment link",
        description: "Issue a fresh Paystack link after a failed payment. Checks the old link didn't succeed first.",
        inputSchema: z.object({ buyer_id: buyerId, order_id: orderId }),
      },
      async (a) => guarded("retry_payment", () => retryPayment(a.buyer_id, a.order_id)),
    );

    server.registerTool(
      "get_orders",
      {
        title: "Get orders",
        description: "Look up this buyer's orders and their escrow status. Pass order_id for one order, or omit it for the 5 most recent.",
        inputSchema: z.object({ buyer_id: buyerId, order_id: orderId.optional() }),
      },
      async (a) => guarded("get_orders", () => getOrders(a.buyer_id, a.order_id)),
    );

    server.registerTool(
      "confirm_delivery",
      {
        title: "Confirm delivery (release funds)",
        description:
          "Release the held money to the seller. Irreversible. Only call when the buyer has clearly said the order arrived and they're satisfied. If they report any problem, use open_dispute instead.",
        inputSchema: z.object({ buyer_id: buyerId, order_id: orderId }),
      },
      async (a) => guarded("confirm_delivery", () => confirmDelivery(a.buyer_id, a.order_id)),
    );

    server.registerTool(
      "open_dispute",
      {
        title: "Open dispute",
        description:
          "Freeze the held money because the buyer reports a problem (not delivered, wrong item, damaged, wrong size). Then hand over to a human.",
        inputSchema: z.object({
          buyer_id: buyerId,
          order_id: orderId,
          reason: z.string().min(3).describe("The buyer's problem in their words"),
        }),
      },
      async (a) => guarded("open_dispute", () => openDispute(a.buyer_id, a.order_id, a.reason)),
    );

    server.registerTool(
      "cancel_order",
      {
        title: "Cancel order",
        description:
          "Cancel an order. Before payment: cancels with no charge. Paid but not shipped: refunds through Paystack. Shipped orders can't be cancelled here. Confirm with the buyer first.",
        inputSchema: z.object({ buyer_id: buyerId, order_id: orderId }),
      },
      async (a) => guarded("cancel_order", () => cancelOrder(a.buyer_id, a.order_id)),
    );
  },
  { serverInfo: { name: "tolus-closet-escrow", version: "0.1.0" } },
);

// Chord sends the token we register as auth_type=bearer.
async function authed(req: Request): Promise<Response> {
  const expected = process.env.MCP_TOKEN;
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return Response.json({ error: "Server misconfigured: MCP_TOKEN not set" }, { status: 500 });
    }
  } else if (req.headers.get("authorization") !== `Bearer ${expected}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return handler(req);
}

export { authed as GET, authed as POST, authed as DELETE };
