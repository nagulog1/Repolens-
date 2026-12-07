import type { Collection, Document } from "mongodb";

/**
 * Token-bucket rate limiting.
 *
 * Each key (e.g. "ask:user:<id>") owns a bucket of `capacity` tokens that refills
 * continuously at `refillPerSec`. A request spends `cost` tokens (an LLM call can
 * cost more than a cheap GET). Bursts up to `capacity` are allowed; the sustained
 * rate is bounded by `refillPerSec`.
 *
 * Two stores share one algorithm:
 *  - MemoryBucketStore: single-process, used in tests and local dev.
 *  - MongoBucketStore: one atomic findOneAndUpdate with an aggregation-pipeline
 *    update, so limits hold across many server instances with no race between
 *    read and write (no Redis required).
 */
export interface BucketPolicy {
  capacity: number;
  refillPerSec: number;
}

export interface BucketResult {
  allowed: boolean;
  remaining: number;
  /** Seconds until `cost` tokens will be available (0 when allowed). */
  retryAfterSec: number;
}

export interface BucketStore {
  take(key: string, policy: BucketPolicy, cost?: number, now?: number): Promise<BucketResult>;
}

interface BucketState {
  tokens: number;
  updatedAt: number;
}

/** Pure refill + spend step. Shared by the memory store and the unit tests. */
export function step(state: BucketState | undefined, policy: BucketPolicy, cost: number, now: number): BucketState & BucketResult {
  const prev = state ?? { tokens: policy.capacity, updatedAt: now };
  const elapsedSec = Math.max(0, (now - prev.updatedAt) / 1000);
  const refilled = Math.min(policy.capacity, prev.tokens + elapsedSec * policy.refillPerSec);
  const allowed = refilled >= cost;
  const tokens = allowed ? refilled - cost : refilled;
  const retryAfterSec = allowed ? 0 : Math.ceil((cost - refilled) / policy.refillPerSec);
  return { tokens, updatedAt: now, allowed, remaining: Math.floor(tokens), retryAfterSec };
}

export class MemoryBucketStore implements BucketStore {
  private buckets = new Map<string, BucketState>();
  async take(key: string, policy: BucketPolicy, cost = 1, now = Date.now()) {
    const next = step(this.buckets.get(key), policy, cost, now);
    this.buckets.set(key, { tokens: next.tokens, updatedAt: next.updatedAt });
    return { allowed: next.allowed, remaining: next.remaining, retryAfterSec: next.retryAfterSec };
  }
}

export class MongoBucketStore implements BucketStore {
  constructor(private coll: Collection<Document>) {}

  async take(key: string, policy: BucketPolicy, cost = 1, now = Date.now()): Promise<BucketResult> {
    const { capacity, refillPerSec } = policy;
    // Idle buckets are reaped by a TTL index once they would be full again anyway.
    const ttlMs = Math.ceil((capacity / refillPerSec) * 1000) + 60_000;
    const doc = await this.coll.findOneAndUpdate(
      { _id: key as unknown as Document["_id"] },
      [
        {
          $set: {
            tokens: {
              $min: [
                capacity,
                {
                  $add: [
                    { $ifNull: ["$tokens", capacity] },
                    { $multiply: [{ $divide: [{ $max: [0, { $subtract: [now, { $ifNull: ["$updatedAt", now] }] }] }, 1000] }, refillPerSec] },
                  ],
                },
              ],
            },
          },
        },
        { $set: { allowed: { $gte: ["$tokens", cost] } } },
        {
          $set: {
            tokens: { $cond: ["$allowed", { $subtract: ["$tokens", cost] }, "$tokens"] },
            updatedAt: now,
            expiresAt: new Date(now + ttlMs),
          },
        },
      ],
      { upsert: true, returnDocument: "after" },
    );
    const tokens = Number(doc?.tokens ?? 0);
    const allowed = Boolean(doc?.allowed);
    return {
      allowed,
      remaining: Math.floor(tokens),
      retryAfterSec: allowed ? 0 : Math.ceil((cost - tokens) / refillPerSec),
    };
  }
}
