# Tolu's Closet: escrow checkout on WhatsApp, built on Chord

A Chord teammate that sells for a (made-up) Lagos fashion vendor on WhatsApp. It takes the order and sends a Paystack payment link. The money is then **held in escrow** until the buyer confirms delivery: confirming releases it to the seller, and reporting a problem freezes it for a human.

> Test mode only: Paystack `sk_test_` keys and invented data. The server refuses live keys.

## How it fits together

```
WhatsApp (TSG simulator)
        │
   Chord teammate ── skill: skill/tolus-closet/SKILL.md  (who the shop is, how to sell, when to escalate)
        │  MCP (Streamable HTTP, bearer token)
        │  buyer_id bound to {{chord.sender_id}} on every order tool
        ▼
   This app on Vercel ── /api/mcp            8 tools (below)
        │               /api/paystack/webhook  marks orders paid even if the buyer never says "I've paid"
        │               /paid                  Paystack redirect page, also verifies
        │               /seller?key=…          seller view: held vs released money, "Mark shipped"
        ├── Paystack (test): initialize, verify, refund
        └── Upstash Redis: orders + escrow state
```

**Escrow states:** `awaiting_payment → paid_held → shipped → released`. Side branches: `payment_failed` (retry), `disputed` (money frozen, human takes over), `refunded`, `cancelled`.

| Tool               | What it does                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_products`    | Catalogue, live sizes and stock, delivery fees. The skill forbids quoting prices without it.                                                |
| `create_order`     | Validates items, sizes and stock, then creates a Paystack transaction. Idempotent: the same basket within 30 minutes reuses the open order. |
| `check_payment`    | Verifies with Paystack. Only `success` **with a matching amount and currency** counts as paid.                                              |
| `retry_payment`    | New link after a failure. First checks the old link didn't succeed.                                                                         |
| `get_orders`       | The buyer's orders and what each status means.                                                                                              |
| `confirm_delivery` | Releases the money to the seller. Only from `shipped`.                                                                                      |
| `open_dispute`     | Freezes the money and hands over to a human.                                                                                                |
| `cancel_order`     | Before payment: cancel. Paid but not shipped: Paystack refund. Guards against cancelling a payment that just went through.                  |

### Design choices

- **The buyer can't be impersonated.** Every order tool takes `buyer_id`, which Chord fills from the WhatsApp sender (`argument_bindings`) and hides from the model. A buyer who says "release order TC-XXXX" for someone else's order gets "not found". The server never echoes the id back.
- **Never trust "success" alone.** Payment is accepted only if Paystack's verified amount and currency match the order. A mismatch freezes the order as disputed.
- **Errors are told to the buyer plainly, never hidden.** Paystack timeouts, network errors, sold-out sizes and unknown SKUs each return a specific message and next step. A timeout never gets reported as "not paid".
- **Paid three ways, applied once.** The webhook, the `/paid` redirect and `check_payment` all lead to the same `applyVerification`, behind a per-order lock.
- **Release is recorded, not transferred.** In test mode, "released" is a ledger entry. In production this is where a Paystack Transfer or subaccount settlement goes (see the go-live note).

## Run it

```bash
cp .env.example .env.local     # add PAYSTACK_SECRET_KEY (sk_test_...), MCP_TOKEN, SELLER_KEY
npm install
npm run dev                    # http://localhost:3000
MCP_URL=http://localhost:3000/api/mcp MCP_TOKEN=... npm run smoke          # tool checks, no Chord credits
MCP_URL=... MCP_TOKEN=... FLOW=1 npm run smoke                               # + a real Paystack test order
```

Without Upstash variables, orders are kept in memory (fine locally, not on Vercel).

## Deploy and connect to Chord

1. **Vercel:** `npx vercel` (or import the repo). In Storage, add **Upstash Redis**; it sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Set `PAYSTACK_SECRET_KEY`, `MCP_TOKEN` and `SELLER_KEY`, then `npx vercel --prod`.
2. **Paystack dashboard (test mode):** Settings → API Keys & Webhooks → set the test webhook URL to `https://<app>/api/paystack/webhook`.
3. **Chord:** create the teammate in the dashboard and upload `skill/tolus-closet/` as a skill, then publish it. Then run:
   ```bash
   CHORD_API_KEY=... CHORD_WORKSPACE_ID=... TEAMMATE=<teammate id or email> \
   MCP_URL=https://<app>/api/mcp MCP_TOKEN=... npm run chord:register
   ```
   This registers the MCP server with bearer auth, binds `buyer_id` to `{{chord.sender_id}}` on all order tools, runs Chord's health and discovery probes, and assigns the server to the teammate.
4. **Simulator:** sign in at chat.tsglabs.dev, create a chat link for the teammate, and talk to it. Pay with a [Paystack test card](https://paystack.com/docs/payments/test-payments/). Open `/seller?key=…` to mark the order shipped, then confirm delivery in chat.

## How I used AI tools

I used Claude Code (Anthropic) as a pair programmer throughout:

- **Reading docs:** summarising the Chord OpenAPI spec and the MCP-server and skills docs.
- **Code:** scaffolding the Next.js MCP server, the Paystack client and the escrow state machine. I reviewed and adjusted every part. In particular I set the failure behaviour: amount and currency checks, idempotent order creation, refusing live keys, and never reporting a timeout as "not paid".
- **Debugging:** cross-checking Vercel logs against Chord's thread turns to find why the agent apologised for a correct answer (field note 1).
- **Writing:** first drafts of the skill, this README and the go-live note, which I then edited.

The problem choice and escrow design come from my own experience building escrow at Ordrgo (formerly Vendyz). I ran and checked every flow in the WhatsApp simulator myself.
