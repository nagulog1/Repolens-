import { getDb } from "../db.js";
import { MemoryBucketStore, MongoBucketStore, type BucketStore } from "./token-bucket.js";

let store: BucketStore | undefined;
export function bucketStore(): BucketStore {
  if (!store) store = process.env.NODE_ENV === "test" ? new MemoryBucketStore() : new MongoBucketStore(getDb().collection("rate_limits"));
  return store;
}

/** Tiered policies: cheap reads are generous, LLM calls are scarce. */
export const policies = {
  api: { capacity: 120, refillPerSec: 2 }, // ~120 req/min per user or IP
  ask: { capacity: 10, refillPerSec: 60 / 3600 }, // burst 10, then ~60 questions/hour
  reindex: { capacity: 3, refillPerSec: 1 / 600 }, // 3 manual re-indexes, then 1 per 10 min
  prReview: { capacity: 20, refillPerSec: 20 / 3600 }, // per repo: 20 reviews/hour from webhooks
  webhook: { capacity: 300, refillPerSec: 5 }, // per source IP, protects the public endpoint
} as const;
