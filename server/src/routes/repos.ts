import { Router } from "express";
import { z } from "zod";
import { config } from "../config.js";
import { collections, ObjectId, type RepoDoc } from "../db.js";
import { requireAuth, userToken } from "../auth/session.js";
import { githubClient } from "../github/client.js";
import { enqueue } from "../jobs/queue.js";
import { rateLimit } from "../ratelimit/middleware.js";
import { bucketStore, policies } from "../ratelimit/index.js";
import { HttpError } from "../lib/errors.js";

export const reposRouter = Router();
reposRouter.use(requireAuth);

const publicRepo = (r: RepoDoc) => ({
  id: r._id.toHexString(),
  fullName: r.fullName,
  defaultBranch: r.defaultBranch,
  indexStatus: r.indexStatus,
  indexedSha: r.indexedSha,
  progress: r.progress,
  lastError: r.lastError,
  webhookInstalled: Boolean(r.webhookId),
  updatedAt: r.updatedAt,
});

export async function loadOwnedRepo(userId: ObjectId, id: string) {
  if (!ObjectId.isValid(id)) throw new HttpError(404, "Repo not found");
  const repo = await collections.repos().findOne({ _id: new ObjectId(id), ownerUserId: userId });
  if (!repo) throw new HttpError(404, "Repo not found");
  return repo;
}

/** Repos the signed-in user can connect (from GitHub). */
reposRouter.get("/available", async (req, res) => {
  const gh = githubClient(userToken(req.user!));
  const { data } = await gh.repos.listForAuthenticatedUser({ sort: "updated", per_page: 100, affiliation: "owner,collaborator,organization_member" });
  res.json(data.map((r) => ({ githubRepoId: r.id, fullName: r.full_name, private: r.private, description: r.description, language: r.language, permissions: r.permissions })));
});

reposRouter.get("/", async (req, res) => {
  const repos = await collections.repos().find({ ownerUserId: req.user!._id }).sort({ updatedAt: -1 }).toArray();
  res.json(repos.map(publicRepo));
});

reposRouter.get("/:id", async (req, res) => {
  res.json(publicRepo(await loadOwnedRepo(req.user!._id, req.params.id)));
});

/** Connect a repo: install the webhook, then queue the initial index. */
reposRouter.post("/", async (req, res) => {
  const { fullName } = z.object({ fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }).parse(req.body);
  const [owner, name] = fullName.split("/") as [string, string];
  const gh = githubClient(userToken(req.user!));
  const { data: gr } = await gh.repos.get({ owner, repo: name });

  const now = new Date();
  const repo = await collections.repos().findOneAndUpdate(
    { githubRepoId: gr.id },
    {
      $set: { fullName: gr.full_name, defaultBranch: gr.default_branch, ownerUserId: req.user!._id, updatedAt: now },
      $setOnInsert: { indexStatus: "pending", createdAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );

  if (!repo!.webhookId && gr.permissions?.admin) {
    try {
      const { data: hook } = await gh.repos.createWebhook({
        owner,
        repo: name,
        events: ["push", "pull_request"],
        config: { url: `${config().PUBLIC_URL}/webhooks/github`, content_type: "json", secret: config().GITHUB_WEBHOOK_SECRET, insecure_ssl: "0" },
      });
      await collections.repos().updateOne({ _id: repo!._id }, { $set: { webhookId: hook.id } });
      repo!.webhookId = hook.id;
    } catch (err) {
      req.log.warn({ err }, "Webhook install failed; PR reviews will be manual");
    }
  }

  await enqueue("index_repo", { repoId: repo!._id.toHexString() }, { dedupeKey: `index:${repo!._id.toHexString()}` });
  res.status(201).json(publicRepo(repo!));
});

reposRouter.post(
  "/:id/reindex",
  rateLimit({ name: "reindex", policy: policies.reindex, store: bucketStore }),
  async (req, res) => {
    const repo = await loadOwnedRepo(req.user!._id, req.params.id as string);
    await enqueue("index_repo", { repoId: repo._id.toHexString() }, { dedupeKey: `index:${repo._id.toHexString()}` });
    res.status(202).json({ queued: true });
  },
);

/** Manually trigger a review (useful when the webhook isn't installed). */
reposRouter.post("/:id/pulls/:number/review", async (req, res) => {
  const repo = await loadOwnedRepo(req.user!._id, req.params.id);
  const prNumber = z.coerce.number().int().positive().parse(req.params.number);
  await enqueue("review_pr", { repoId: repo._id.toHexString(), prNumber }, { dedupeKey: `review:${repo._id.toHexString()}:${prNumber}` });
  res.status(202).json({ queued: true });
});

reposRouter.get("/:id/reviews", async (req, res) => {
  const repo = await loadOwnedRepo(req.user!._id, req.params.id);
  const reviews = await collections.reviews().find({ repoId: repo._id }).sort({ createdAt: -1 }).limit(50).toArray();
  res.json(reviews.map(({ _id, repoId: _r, ...r }) => ({ id: _id!.toHexString(), ...r })));
});
