export default function Home() {
  return (
    <main>
      <h1>Tolu&apos;s Closet – escrow checkout</h1>
      <p>Test-mode tool server for a Chord WhatsApp teammate. Made-up shop, Paystack test keys only.</p>
      <ul>
        <li><code>/api/mcp</code>: MCP server (Streamable HTTP, bearer auth)</li>
        <li><code>/api/paystack/webhook</code>: Paystack webhook</li>
        <li><code>/seller?key=…</code>: seller view (mark orders shipped)</li>
      </ul>
    </main>
  );
}
