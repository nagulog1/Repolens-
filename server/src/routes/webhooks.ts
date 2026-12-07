import express, { Router } from "express";
import { config } from "../config.js";
import { collections } from "../db.js";
import { verifyGithubSignature, REVIEWABLE_PR_ACTIONS } from "../github/webhooks.js";
import { enqueue } from "../jobs/queue.js";
import { rateLimit } from "../ratelimit/middleware.js";
import { bucketStore, policies } from "../ratelimit/index.js";
import { logger } from "../lib/logger.js";

/**
 * POST /webhooks/github
 *
 * 1. Rate-limit by source IP (the endpoint is public).
 * 2. Verify HMAC-SHA256 over the raw body (constant-time compare).
 * 3. Deduplicate by X-GitHub-Delivery (GitHub retries; we must be idempotent).
 * 4. Enqueue work and return 202 immediately (GitHub times out after 10s).
 */
export const webhooksRouter = Router();

webhooksRouter.post(
  "/github",
  rateLimit({ name: "webhook", policy: policies.webhook, store: bucketStore, key: (req) => `ip:${req.ip}` }),
  express.raw({ type: "application/json", limit: "5mb" }),
  async (req, res) => {
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verifyGithubSignature(raw, req.header("x-hub-signature-256"), config().GITHUB_WEBHOOK_SECRET)) {
      res.status(401).json({ error: "Invalid signature" });
      return;
    }

    const event = req.header("x-github-event") ?? "unknown";
    const deliveryId = req.header("x-github-delivery");
    if (!deliveryId) {
      res.status(400).json({ error: "Missing delivery id" });
      return;
    }

    try {
      await collections.webhookDeliveries().insertOne({ _id: deliveryId, event, receivedAt: new Date() });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        res.status(200).json({ duplicate: true });
        return;
      }
      throw err;
    }

    const payload = JSON.parse(raw.toString("utf8"));
    const result = await route(event, payload);
    logger.info({ event, deliveryId, result }, "webhook handled");
    res.status(202).json({ result });
  },
);

async function route(event: string, payload: any): Promise<string> {
  if (event === "ping") return "pong";
  const repo = payload.repository?.id ? await collections.repos().findOne({ githubRepoId: payload.repository.id }) : null;
  if (!repo) return "ignored: repo not connected";
  const repoId = repo._id.toHexString();

  if (event === "push") {
    if (payload.ref !== `refs/heads/${repo.defaultBranch}`) return "ignored: not default branch";
    await enqueue("index_repo", { repoId, ref: payload.after }, { dedupeKey: `index:${repoId}` });
    return "queued: incremental reindex";
  }

  if (event === "pull_request") {
    if (!REVIEWABLE_PR_ACTIONS.has(payload.action) || payload.pull_request?.draft) return `ignored: action ${payload.action}`;
    // Per-repo budget so a busy repo (or a push loop) can't run up the LLM bill.
    const budget = await bucketStore().take(`pr-review:repo:${repoId}`, policies.prReview);
    if (!budget.allowed) return `skipped: review budget exhausted, retry in ${budget.retryAfterSec}s`;
    const prNumber = payload.pull_request.number as number;
    // Debounce 20s and dedupe per PR: a burst of pushes yields one review of the latest head.
    await enqueue("review_pr", { repoId, prNumber }, { dedupeKey: `review:${repoId}:${prNumber}`, delayMs: 20_000 });
    return `queued: review PR #${prNumber}`;
  }
  return `ignored: event ${event}`;
}
