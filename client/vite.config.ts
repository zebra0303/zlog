import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig(({ mode }) => {
  // 루트(..)의 .env 파일에서 PORT 환경변수 로드
  const env = loadEnv(mode, path.resolve(__dirname, ".."), "");
  const apiPort = env.PORT || "3000";
  const apiTarget = `http://localhost:${apiPort}`;

  return {
    envDir: path.resolve(__dirname, ".."),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      rollupOptions: {
        external: ["mermaid"],
        // Chunk splitting optimization for performance
        output: {
          manualChunks: {
            "react-vendor": ["react", "react-dom", "react-dom/client", "react-router"],
            // Keep state/query libraries in a stable cacheable vendor chunk
            "query-vendor": ["@tanstack/react-query", "zustand"],
            "ui-vendor": ["lucide-react"],
            "markdown-vendor": [
              "remark-parse",
              "remark-rehype",
              "rehype-stringify",
              "rehype-raw",
              "rehype-sanitize",
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/uploads": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/rss.xml": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/site.webmanifest": {
          target: apiTarget,
          changeOrigin: true,
        },
        "/category": {
          target: apiTarget,
          changeOrigin: true,
          // /category/:slug/rss.xml만 프록시
          bypass(req) {
            if (req.url?.endsWith("/rss.xml")) return undefined;
            return req.url;
          },
        },
      },
    },
  };
});
