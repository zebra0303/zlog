import type { Context } from "hono";
import { extractClientIp } from "@zebra/core/server";

/**
 * Extract client IP consistently across all Hono routes and middleware.
 * Only trusts proxy headers (CF-Connecting-IP, X-Real-IP, X-Forwarded-For) when TRUST_PROXY=true.
 */
export function getClientIp(c: Context): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  const remoteAddress = incoming?.socket?.remoteAddress;
  return extractClientIp(c.req.raw.headers, remoteAddress, process.env.TRUST_PROXY === "true");
}
