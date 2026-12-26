import { createRequire } from "node:module";

interface GeoipModule {
  lookup(ip: string): { country?: string } | null;
}

const require = createRequire(import.meta.url);
let geoipModule: GeoipModule | null = null;
let loadAttempted = false;

/**
 * Lazy-load geoip-lite on first lookup so server startup and idle memory do not pay ~120MB eagerly.
 */
export function lookupCountry(ip: string | null | undefined): string | null {
  if (!ip || ip === "unknown") return null;

  if (!loadAttempted) {
    loadAttempted = true;
    try {
      geoipModule = require("geoip-lite") as GeoipModule;
    } catch (err) {
      console.warn("⚠️ Failed to lazy-load geoip-lite:", err);
      geoipModule = null;
    }
  }

  if (!geoipModule) return null;
  try {
    return geoipModule.lookup(ip)?.country ?? null;
  } catch {
    return null;
  }
}
