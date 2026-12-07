import { collections, ObjectId } from "../db.js";
import { userToken } from "../auth/session.js";
import { githubClient } from "../github/client.js";
import { indexRepository } from "../rag/indexer.js";
import { reviewPullRequest } from "../review/pr-reviewer.js";
import type { JobType } from "./queue.js";

async function loadRepo(repoId: unknown) {
  const repo = await collections.repos().findOne({ _id: new ObjectId(String(repoId)) });
  if (!repo) throw new Error(`Repo ${String(repoId)} not found`);
  const owner = await collections.users().findOne({ _id: repo.ownerUserId });
  if (!owner) throw new Error("Repo owner not found");
  return { repo, gh: githubClient(userToken(owner)) };
}

export const handlers: Record<JobType, (p: Record<string, unknown>) => Promise<void>> = {
  async index_repo(p) {
    const { repo, gh } = await loadRepo(p.repoId);
    await collections.repos().updateOne({ _id: repo._id }, { $set: { indexStatus: "indexing", updatedAt: new Date() }, $unset: { lastError: "" } });
    try {
      const { sha } = await indexRepository(gh, repo, p.ref as string | undefined);
      await collections.repos().updateOne({ _id: repo._id }, { $set: { indexStatus: "ready", indexedSha: sha, updatedAt: new Date() } });
    } catch (err) {
      await collections.repos().updateOne({ _id: repo._id }, { $set: { indexStatus: "failed", lastError: String(err), updatedAt: new Date() } });
      throw err;
    }
  },
  async review_pr(p) {
    const { repo, gh } = await loadRepo(p.repoId);
    await reviewPullRequest(gh, { repo, prNumber: Number(p.prNumber) });
  },
};
