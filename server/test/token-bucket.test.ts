import { describe, expect, it } from "vitest";
import { MemoryBucketStore, step } from "../src/ratelimit/token-bucket.js";

const policy = { capacity: 3, refillPerSec: 1 };

describe("token bucket", () => {
  it("allows a burst up to capacity, then rejects with Retry-After", async () => {
    const store = new MemoryBucketStore();
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) expect((await store.take("k", policy, 1, t)).allowed).toBe(true);
    const denied = await store.take("k", policy, 1, t);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBe(1);
  });

  it("refills continuously and never exceeds capacity", async () => {
    const store = new MemoryBucketStore();
    const t = 0;
    for (let i = 0; i < 3; i++) await store.take("k", policy, 1, t);
    expect((await store.take("k", policy, 1, t + 1500)).allowed).toBe(true);
    expect(step({ tokens: 0, updatedAt: 0 }, policy, 0, 60_000).tokens).toBe(3);
  });

  it("supports weighted costs", () => {
    const r = step(undefined, { capacity: 10, refillPerSec: 1 }, 7, 0);
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(3);
    expect(step({ tokens: 3, updatedAt: 0 }, { capacity: 10, refillPerSec: 1 }, 7, 0).retryAfterSec).toBe(4);
  });

  it("isolates keys", async () => {
    const store = new MemoryBucketStore();
    for (let i = 0; i < 3; i++) await store.take("a", policy, 1, 0);
    expect((await store.take("b", policy, 1, 0)).allowed).toBe(true);
  });
});
