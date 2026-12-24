import app from "./app/app.js";
import { env } from "./config/env.config.js";
import { disconnectCache } from "./lib/cache.js";
import { prisma } from "./lib/prisma.js";
import { startTorExitListScheduler } from "./middlewares/torBlocker.middleware.js";
import { closeAllNotificationStreams } from "./modules/notifications/notification.controller.js";

const server = app.listen(env.PORT, () => {
  console.log(`OZYIN API running on port ${env.PORT}`);
  console.log(`Environment: ${env.NODE_ENV}`);
  startTorExitListScheduler();
});

// Slowloris / slow-body DoS mitigation
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 65_000;

let isShuttingDown = false;

const gracefulShutdown = (signal: string): void => {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  console.log(`${signal} received. Starting graceful shutdown...`);

  closeAllNotificationStreams();
  server.closeIdleConnections?.();

  const forceTimer = setTimeout(() => {
    console.error("Graceful shutdown timed out; forcing connection close.");
    server.closeAllConnections?.();
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close(async (error) => {
    clearTimeout(forceTimer);
    if (error) {
      console.error("HTTP server shutdown failed:", error);
      process.exitCode = 1;
    }

    try {
      await Promise.all([prisma.$disconnect(), disconnectCache()]);
      console.log("Database and cache connections closed cleanly.");
    } catch (disconnectError) {
      console.error("Resource disconnection failed:", disconnectError);
      process.exitCode = 1;
    }

    console.log("OZYIN server shutdown completed.");
  });
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
