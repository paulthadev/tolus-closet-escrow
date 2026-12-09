// Register the deployed MCP server with Chord, bind buyer_id to the WhatsApp
// sender on every tool, check health/discovery, and assign it to a teammate.
//
//   CHORD_API_KEY=chord_live_... CHORD_WORKSPACE_ID=... TEAMMATE=<teammate id or email> \
//   MCP_URL=https://<your-app>.vercel.app/api/mcp MCP_TOKEN=... npm run chord:register
//
// The API key needs: mcp:create, mcp:read, mcp:manage, teammate:read, teammate:update.

const API = process.env.CHORD_API_BASE ?? "https://api.chordhq.xyz";
const key = must("CHORD_API_KEY");
const mcpUrl = must("MCP_URL");
const mcpToken = must("MCP_TOKEN");
let ws = process.env.CHORD_WORKSPACE_ID;
let teammate = process.env.TEAMMATE;
const teammateName = process.env.TEAMMATE_NAME ?? "Tolu's Closet";

function must(name: string): string {
  const v = process.env[name]?.replace(/^"|"$/g, "");
  if (!v) throw new Error(`Set ${name}`);
  return v;
}

const arr = (j: any): any[] => (Array.isArray(j) ? j : (j?.data ?? j?.items ?? j?.teammates ?? j?.mcp_servers ?? []));

async function chord(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Request-ID": crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = (() => { try { return JSON.parse(text); } catch { return text; } })();
  console.log(`${method} ${path} → ${res.status} (request id ${res.headers.get("x-request-id")})`);
  if (!res.ok) console.log(JSON.stringify(json, null, 2));
  return { status: res.status, json };
}

// Every tool that acts on a buyer's orders takes buyer_id. Binding it means
// the model never sees it and can't be talked into using someone else's.
const BOUND_TOOLS = ["create_order", "check_payment", "retry_payment", "get_orders", "confirm_delivery", "open_dispute", "cancel_order"];
const argument_bindings = BOUND_TOOLS.map((tool) => ({ tool, argument: "buyer_id", value: "{{chord.sender_id}}" }));

const body = {
  name: "Tolus Closet Escrow",
  url: mcpUrl,
  transport: "streamable_http",
  auth_type: "bearer",
  auth_token: mcpToken,
  enabled: true,
  argument_bindings,
};

// Find the teammate (and its workspace) by name if ids weren't given.
if (!teammate || !ws) {
  const tm = await chord("GET", `/v1/teammates`);
  const all = arr(tm.json);
  console.log("teammates:", all.map((t) => `${t.name ?? t.display_name} (${t.id})`).join(", ") || JSON.stringify(tm.json).slice(0, 400));
  const t = all.find((t) => (t.id && t.id === teammate) || (t.email && t.email === teammate) || (t.name ?? t.display_name) === teammateName);
  if (!t) throw new Error(`Couldn't find teammate "${teammate ?? teammateName}". Set TEAMMATE to its id.`);
  teammate ??= t.id;
  ws ??= t.workspace_id ?? t.workspaceId ?? t.workspace?.id ?? t.workspace_ids?.[0];
  if (!ws) {
    console.log(JSON.stringify(t, null, 2));
    throw new Error("Couldn't find the teammate's workspace id in the response above. Set CHORD_WORKSPACE_ID.");
  }
  console.log(`using teammate ${teammate} in workspace ${ws}`);
}

const existing = await chord("GET", `/v1/workspaces/${ws}/mcp-servers`);
const list: any[] = arr(existing.json);
const found = list.find((s) => s.url === mcpUrl || s.name === body.name);

let id: string;
if (found) {
  id = found.id;
  await chord("PUT", `/v1/workspaces/${ws}/mcp-servers/${id}`, body);
} else {
  const created = await chord("POST", `/v1/workspaces/${ws}/mcp-servers`, body);
  id = created.json?.id ?? created.json?.data?.id;
  if (!id) throw new Error("Registration failed; see the response above.");
}
console.log("MCP server id:", id);

const health = await chord("POST", `/v1/workspaces/${ws}/mcp-servers/${id}/health`);
console.log("health:", JSON.stringify(health.json));
const tools = await chord("POST", `/v1/workspaces/${ws}/mcp-servers/${id}/tools`);
console.log("tools:", Array.isArray(tools.json) ? tools.json.map((t: any) => t.name) : JSON.stringify(tools.json));

if (teammate) {
  await chord("PUT", `/v1/teammates/${encodeURIComponent(teammate)}/mcp-servers`, { mcp_server_ids: [id] });
  const check = await chord("GET", `/v1/teammates/${encodeURIComponent(teammate)}/mcp-servers`);
  console.log("teammate servers:", JSON.stringify(check.json));
} else {
  console.log("Set TEAMMATE=<id or email> to assign the server to your teammate.");
}
console.log("Note: Chord says new bindings can take up to 5 minutes to apply.");
