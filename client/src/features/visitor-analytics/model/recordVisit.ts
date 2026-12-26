import { api } from "@/shared/api/client";

/**
 * Record an anonymous site visit. Accepts auth state from caller to avoid cross-feature imports (FSD).
 */
export function recordVisit(isAuthenticated: boolean) {
  if (isAuthenticated) return;

  void api.post("/analytics/visit").catch(() => {
    // silently fail
  });
}
