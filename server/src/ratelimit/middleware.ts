import type { NextFunction, Request, Response } from "express";
import type { BucketPolicy, BucketStore } from "./token-bucket.js";

interface Options {
  name: string;
  policy: BucketPolicy;
  store: () => BucketStore;
  /** Per-user when signed in, else per-IP. */
  key?: (req: Request) => string;
  cost?: (req: Request) => number;
}

/** Express middleware that sets IETF RateLimit-* headers and answers 429 with Retry-After. */
export function rateLimit(opts: Options) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const who = opts.key?.(req) ?? (req.user ? `user:${req.user._id.toHexString()}` : `ip:${req.ip}`);
    const result = await opts.store().take(`${opts.name}:${who}`, opts.policy, opts.cost?.(req) ?? 1);
    res.setHeader("RateLimit-Limit", String(opts.policy.capacity));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, result.remaining)));
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      res.status(429).json({ error: "Too many requests", retryAfterSec: result.retryAfterSec });
      return;
    }
    next();
  };
}
