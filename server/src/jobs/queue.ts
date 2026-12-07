import { ObjectId, type Collection } from "mongodb";
import { getDb } from "../db.js";
import { logger } from "../lib/logger.js";

/**
 * Durable job queue on MongoDB.
 *
 * Webhook handlers must answer GitHub within 10 seconds, but indexing a repo or
 * reviewing a PR takes much longer. So handlers only enqueue and return 202;
 * workers claim jobs atomically (findOneAndUpdate), retry with exponential
 * backoff, and recover jobs whose worker died (lease expiry).
 *
 * `dedupeKey` collapses bursts: five quick pushes to a PR queue one review of
 * the latest head, not five.
 */
export type JobType = "index_repo" | "review_pr";

export interface JobDoc {
  _id: ObjectId;
  type: JobType;
  payload: Record<string, unknown>;
  dedupeKey?: string;
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  leaseUntil?: Date;
  lastError?: string;
  createdAt: Date;
}

type Handler = (payload: Record<string, unknown>) => Promise<void>;

const LEASE_MS = 10 * 60_000;
const jobs = (): Collection<JobDoc> => getDb().collection("jobs");

export async function enqueue(type: JobType, payload: Record<string, unknown>, opts: { dedupeKey?: string; delayMs?: number } = {}) {
  try {
    await jobs().insertOne({
      _id: new ObjectId(),
      type,
      payload,
      dedupeKey: opts.dedupeKey,
      status: "queued",
      attempts: 0,
      maxAttempts: 3,
      runAt: new Date(Date.now() + (opts.delayMs ?? 0)),
      createdAt: new Date(),
    });
  } catch (err) {
    // Duplicate key => an equivalent job is already queued/running: coalesce.
    if ((err as { code?: number }).code === 11000) {
      if (opts.dedupeKey) await jobs().updateOne({ dedupeKey: opts.dedupeKey, status: "queued" }, { $set: { payload } });
      return;
    }
    throw err;
  }
}

export function startWorker(handlers: Record<JobType, Handler>, { concurrency = 2, pollMs = 2000 } = {}) {
  let stopped = false;
  const loop = async () => {
    while (!stopped) {
      const job = await claim();
      if (!job) {
        await new Promise((r) => setTimeout(r, pollMs));
        continue;
      }
      try {
        await handlers[job.type](job.payload);
        await jobs().updateOne({ _id: job._id }, { $set: { status: "done" }, $unset: { leaseUntil: "", dedupeKey: "" } });
      } catch (err) {
        const failed = job.attempts >= job.maxAttempts;
        logger.error({ err, jobId: job._id, type: job.type, attempt: job.attempts }, failed ? "Job failed permanently" : "Job failed, will retry");
        await jobs().updateOne(
          { _id: job._id },
          {
            $set: { status: failed ? "failed" : "queued", lastError: String(err), runAt: new Date(Date.now() + 2 ** job.attempts * 15_000) },
            $unset: failed ? { leaseUntil: "", dedupeKey: "" } : { leaseUntil: "" },
          },
        );
      }
    }
  };
  for (let i = 0; i < concurrency; i++) void loop();
  return () => {
    stopped = true;
  };
}

async function claim(): Promise<JobDoc | null> {
  const now = new Date();
  return jobs().findOneAndUpdate(
    {
      $or: [
        { status: "queued", runAt: { $lte: now } },
        { status: "running", leaseUntil: { $lt: now } }, // worker crashed mid-job
      ],
    },
    { $set: { status: "running", leaseUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
    { sort: { runAt: 1 }, returnDocument: "after" },
  );
}
