import { Router } from "express";
import { prisma } from "../../lib/prisma.js";

const router = Router();

// Basic server health check
router.get("/", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "OZYIN API is running",
    timestamp: new Date().toISOString(),
  });
});

// Database readiness check
router.get("/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    res.status(200).json({
      success: true,
      message: "OZYIN API is ready",
      services: {
        api: "healthy",
        database: "healthy",
      },
      timestamp: new Date().toISOString(),
    });
  } catch {
    res.status(503).json({
      success: false,
      message: "OZYIN API is not ready",
      services: {
        api: "healthy",
        database: "unavailable",
      },
      timestamp: new Date().toISOString(),
    });
  }
});

export default router;
