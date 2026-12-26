// Must be imported first so process.env is populated before DB/auth modules initialize
import "./env.js";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { bootstrap, autoRepairPostImageDimensions } from "./services/bootstrap.js";
import { startSyncWorker, stopSyncWorker } from "./services/syncService.js";
import { sqlite, analyticsSqlite } from "./db/index.js";

const app = createApp();
const port = Number(process.env.PORT) || 3000;

function main() {
  bootstrap();
  startSyncWorker();
  const server = serve({ fetch: app.fetch, port }, () => {
    console.log(`🦓 zlog server running on port ${port}`);
    console.log(`📋 Environment loaded: ADMIN_EMAIL=${process.env.ADMIN_EMAIL ?? "(not set)"}`);
    // Run image dimension backfill asynchronously so cold starts never block on external fetches
    void autoRepairPostImageDimensions().catch((err: unknown) => {
      console.warn("⚠️ Background image dimension repair failed:", err);
    });
  });

  // Guard shutdown against duplicate SIGINT/SIGTERM delivery and drain idle keep-alive sockets
  let isShuttingDown = false;
  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n🛑 Received ${signal}, shutting down gracefully...`);
    stopSyncWorker();
    const closeable = server as typeof server & { closeIdleConnections?: () => void };
    closeable.closeIdleConnections?.();
    server.close(() => {
      try {
        sqlite.close();
        analyticsSqlite.close();
      } catch {
        // Ignore close errors if already closed
      }
      process.exit(0);
    });
    setTimeout(() => {
      process.exit(1);
    }, 10_000).unref();
  };

  process.on("SIGINT", () => {
    shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    shutdown("SIGTERM");
  });
}

main();
