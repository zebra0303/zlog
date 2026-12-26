import { create } from "zustand";
import { api } from "@/shared/api/client";
import type { PublicOwner, LoginResponse, MeResponse } from "@zlog/shared";

interface AuthState {
  owner: PublicOwner | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: (options?: { silent?: boolean }) => Promise<void>;
  checkAuth: () => Promise<void>;
}

function clearServiceWorkerApiCache() {
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.controller?.postMessage({ type: "CLEAR_API_CACHE" });
  }
}

export const useAuthStore = create<AuthState>((set) => ({
  owner: null,
  isAuthenticated: false,
  isLoading: true,
  login: async (email: string, password: string) => {
    const data = await api.post<LoginResponse>("/auth/login", { email, password });
    set({ owner: data.owner, isAuthenticated: true });
  },
  logout: async (options) => {
    try {
      await api.post("/auth/logout");
    } catch {
      // Ignore errors on logout
    }
    clearServiceWorkerApiCache();
    set({ owner: null, isAuthenticated: false });

    if (!options?.silent) {
      // Force a full page reload to clear any sensitive data (like secret posts/categories) from memory
      window.location.href = "/";
    }
  },
  checkAuth: async () => {
    try {
      const owner = await api.get<MeResponse>("/auth/me");
      set({ owner, isAuthenticated: true, isLoading: false });
    } catch {
      set({ owner: null, isAuthenticated: false, isLoading: false });
    }
  },
}));

// Setup global 401 interceptor listener
if (typeof window !== "undefined") {
  window.addEventListener("zlog_unauthorized", () => {
    void useAuthStore.getState().logout({ silent: true });
  });
}
