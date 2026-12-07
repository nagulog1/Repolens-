import { config } from "./config.js";
import { connectDb, closeDb } from "./db.js";
import { createApp } from "./app.js";
import { startWorker } from "./jobs/queue.js";
import { handlers } from "./jobs/handlers.js";
import { logger } from "./lib/logger.js";

const cfg = config(); // fail fast on bad env
await connectDb();
const stopWorker = startWorker(handlers, { concurrency: 2 });
const server = createApp().listen(cfg.PORT, () => logger.info(`RepoLens API listening on :${cfg.PORT}`));

async function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  stopWorker();
  server.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
