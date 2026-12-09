import type { ReactNode } from "react";

export const metadata = { title: "Tolu's Closet – escrow checkout (test)" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 760, margin: "40px auto", padding: "0 16px", lineHeight: 1.5, color: "#1a1a1a" }}>
        {children}
      </body>
    </html>
  );
}
