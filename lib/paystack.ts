// Minimal Paystack client (test mode only). Every call returns a tagged result
// instead of throwing, so tools can tell the buyer exactly what went wrong.

import { createHmac, timingSafeEqual } from "node:crypto";

const BASE = "https://api.paystack.co";
const TIMEOUT_MS = 8000;

export type PaystackResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "config" | "network" | "timeout" | "api"; status?: number; message: string };

function secretKey(): PaystackResult<string> {
  const key = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (!key) return { ok: false, kind: "config", message: "PAYSTACK_SECRET_KEY is not set" };
  // Ground rule: test keys only. Refuse to run against live money.
  if (!key.startsWith("sk_test_")) {
    return { ok: false, kind: "config", message: "Refusing to run: PAYSTACK_SECRET_KEY must be a test key (sk_test_...)" };
  }
  return { ok: true, data: key };
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<PaystackResult<T>> {
  const key = secretKey();
  if (!key.ok) return key;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key.data}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: T } | null;
    if (!res.ok || !json?.status) {
      return { ok: false, kind: "api", status: res.status, message: json?.message ?? `HTTP ${res.status}` };
    }
    return { ok: true, data: json.data as T };
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      return { ok: false, kind: "timeout", message: `Paystack did not respond within ${TIMEOUT_MS / 1000}s` };
    }
    return { ok: false, kind: "network", message: (err as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

export type InitData = { authorization_url: string; access_code: string; reference: string };

export function initializeTransaction(args: {
  email: string;
  amount: number;
  reference: string;
  callbackUrl: string;
  metadata: Record<string, unknown>;
}) {
  return call<InitData>("POST", "/transaction/initialize", {
    email: args.email,
    amount: args.amount,
    currency: "NGN",
    reference: args.reference,
    callback_url: args.callbackUrl,
    metadata: args.metadata,
  });
}

export type VerifyData = {
  status: "success" | "failed" | "abandoned" | "ongoing" | "pending" | "processing" | "queued" | "reversed";
  reference: string;
  amount: number;
  currency: string;
  gateway_response: string;
  paid_at: string | null;
  channel: string;
  id: number;
};

export function verifyTransaction(reference: string) {
  return call<VerifyData>("GET", `/transaction/verify/${encodeURIComponent(reference)}`);
}

export function refundTransaction(reference: string) {
  return call<{ status: string; transaction: { reference: string } }>("POST", "/refund", { transaction: reference });
}

/** Paystack signs webhooks with HMAC-SHA512 of the raw body, keyed by the secret key. */
export function isValidWebhookSignature(rawBody: string, signature: string | null): boolean {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key || !signature) return false;
  const expected = createHmac("sha512", key).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
