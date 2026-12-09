// Tolu's Closet: a made-up Lagos fashion vendor that sells on WhatsApp.
// All products, prices and stock are invented test data.
// Prices are in kobo (Paystack's unit): ₦18,500 = 1_850_000.

export type Product = {
  sku: string;
  name: string;
  description: string;
  price: number; // kobo
  stock: Record<string, number>; // size -> units available
};

export const PRODUCTS: Product[] = [
  {
    sku: "ANK-WRAP",
    name: "Ankara wrap dress",
    description: "Midi wrap dress in bold blue-and-orange Ankara print, tie waist.",
    price: 1_850_000,
    stock: { S: 3, M: 5, L: 2, XL: 0 },
  },
  {
    sku: "ADIRE-SET",
    name: "Adire two-piece set",
    description: "Hand-dyed indigo adire shirt and wide-leg trousers.",
    price: 2_400_000,
    stock: { S: 1, M: 0, L: 4, XL: 2 },
  },
  {
    sku: "SILK-KAFTAN",
    name: "Silk kaftan",
    description: "Flowing satin-silk kaftan, emerald green. One size fits most.",
    price: 3_200_000,
    stock: { "ONE SIZE": 6 },
  },
  {
    sku: "RAFFIA-TOTE",
    name: "Raffia tote bag",
    description: "Handwoven raffia tote with leather handles.",
    price: 1_200_000,
    stock: { "ONE SIZE": 8 },
  },
  {
    sku: "LINEN-CORSET",
    name: "Linen corset top",
    description: "Structured linen corset top, cream.",
    price: 1_450_000,
    stock: { S: 0, M: 2, L: 1 },
  },
];

export const DELIVERY_FEES: Record<DeliveryZone, number> = {
  lagos_mainland: 250_000,
  lagos_island: 350_000,
  outside_lagos: 600_000,
};

export type DeliveryZone = "lagos_mainland" | "lagos_island" | "outside_lagos";

export const DELIVERY_DAYS: Record<DeliveryZone, string> = {
  lagos_mainland: "1–2 working days",
  lagos_island: "1–2 working days",
  outside_lagos: "3–5 working days",
};

export function findProduct(sku: string): Product | undefined {
  return PRODUCTS.find((p) => p.sku.toLowerCase() === sku.trim().toLowerCase());
}

export function naira(kobo: number): string {
  return `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}
