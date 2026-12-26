import type { Context, Next } from "hono";
import { createMemoryRateLimiter } from "@zebra/core/server";
import { getClientIp } from "../lib/clientIp.js";

interface RateLimitOptions {
  windowMs?: number;
  max?: number;
  keyFn?: (c: Context) => string;
  message?: string;
}

/**
 * In-memory rate limiter middleware for Hono backed by @zebra/core bounded store
 * and TRUST_PROXY-aware client IP extraction.
 */
export function rateLimit(storeKey: string, options: RateLimitOptions = {}) {
  const {
    windowMs = 60_000,
    max = 60,
    keyFn = getClientIp,
    message = "Too many requests, please try again later.",
  } = options;

  const limiter = createMemoryRateLimiter({ windowMs, max });

  return async (c: Context, next: Next) => {
    // Skip rate limiting in test environment to avoid interfering with test suites
    if (process.env.NODE_ENV === "test") return next();
    const ip = keyFn(c);
    const fullKey = `${storeKey}:${ip}`;
    const result = limiter.check(fullKey);

    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ error: message }, 429);
    }

    await next();
  };
}
