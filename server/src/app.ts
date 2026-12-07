import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { ZodError } from "zod";
import { config } from "./config.js";
import { logger } from "./lib/logger.js";
import { HttpError } from "./lib/errors.js";
import { authRouter } from "./routes/auth.js";
import { reposRouter } from "./routes/repos.js";
import { askRouter } from "./routes/ask.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { rateLimit } from "./ratelimit/middleware.js";
import { bucketStore, policies } from "./ratelimit/index.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1); // correct req.ip behind a tunnel / load balancer, for per-IP limits
  app.use(helmet());
  app.use(pinoHttp({ logger }));

  // Webhooks first: they need the raw body for HMAC verification, before express.json() runs.
  app.use("/webhooks", webhooksRouter);

  app.use(cors({ origin: config().WEB_URL, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/auth", authRouter);
  app.use("/api", rateLimit({ name: "api", policy: policies.api, store: bucketStore }));
  app.use("/api/repos", askRouter);
  app.use("/api/repos", reposRouter);

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof ZodError) return void res.status(400).json({ error: "Invalid request", issues: err.issues });
    const status = (err as { status?: number }).status;
    if (status === 404 || status === 403) return void res.status(status).json({ error: "Not found on GitHub or no access" });
    req.log.error({ err }, "unhandled error");
    res.status(500).json({ error: "Internal error" });
  });
  return app;
}
