import crypto from "node:crypto";

export const WEBHOOK_MAX_AGE_SECONDS = 300; // 5-minute replay window

/**
 * Compute HMAC-SHA256 webhook signature over "{timestamp}.{rawBody}".
 */
export function signWebhookPayload(rawBody: string, timestamp: string, secret: string): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

/**
 * Verify HMAC-SHA256 webhook signature with constant-time comparison and 5-minute replay window.
 */
export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string | undefined,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!timestamp || !signatureHeader || !secret) return false;
  if (!/^\d+$/.test(timestamp)) return false;

  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > WEBHOOK_MAX_AGE_SECONDS) {
    return false;
  }

  const expected = signWebhookPayload(rawBody, timestamp, secret);
  const actualBuf = Buffer.from(signatureHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Constant-time equality check for shared secrets (e.g. subscribe/unsubscribe ownership proof).
 */
export function constantTimeSecretMatch(provided: string | undefined, stored: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(stored, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
