import pLimit from "p-limit";
import type { ObjectId } from "mongodb";
import { collections, type ChunkDoc, type RepoDoc } from "../db.js";
import type { GitHub } from "../github/client.js";
import { chunkFile, embeddingText, shouldIndex, type CodeChunk } from "./chunker.js";
import { embed } from "./embeddings.js";
import { logger } from "../lib/logger.js";

/**
 * RAG ingestion: GitHub tree -> filter -> fetch blobs -> chunk -> embed -> MongoDB.
 *
 * Incremental by content hash: chunks whose (path, content) hash already exists
 * for this repo are kept as-is, so re-indexing after a push only pays to embed
 * what actually changed. Stale chunks are deleted at the end.
 */
export async function indexRepository(gh: GitHub, repo: RepoDoc, ref?: string): Promise<{ sha: string; embedded: number; kept: number }> {
  const [owner, name] = repo.fullName.split("/") as [string, string];
  const branch = ref ?? repo.defaultBranch;
  const { data: commit } = await gh.repos.getCommit({ owner, repo: name, ref: branch });
  const sha = commit.sha;

  const { data: tree } = await gh.git.getTree({ owner, repo: name, tree_sha: commit.commit.tree.sha, recursive: "true" });
  if (tree.truncated) logger.warn({ repo: repo.fullName }, "Git tree truncated by GitHub; indexing the first 100k entries");
  const files = tree.tree.filter((e) => e.type === "blob" && e.path && e.sha && shouldIndex(e.path, e.size ?? 0));

  await setProgress(repo._id, { filesTotal: files.length, filesDone: 0, chunksEmbedded: 0 });

  // Fetch blobs in parallel, bounded so we stay polite to the GitHub API.
  const limit = pLimit(8);
  let filesDone = 0;
  const chunks: CodeChunk[] = [];
  await Promise.all(
    files.map((f) =>
      limit(async () => {
        const { data: blob } = await gh.git.getBlob({ owner, repo: name, file_sha: f.sha! });
        const text = Buffer.from(blob.content, "base64").toString("utf8");
        if (!text.includes("\u0000")) chunks.push(...chunkFile(f.path!, text)); // skip binaries
        if (++filesDone % 25 === 0) await setProgress(repo._id, { filesTotal: files.length, filesDone, chunksEmbedded: 0 });
      }),
    ),
  );

  // Diff against what's already stored.
  const existing = new Set((await collections.chunks().find({ repoId: repo._id }, { projection: { hash: 1 } }).toArray()).map((c) => c.hash));
  const seen = new Set<string>();
  const fresh = chunks.filter((c) => !existing.has(c.hash) && !seen.has(c.hash) && seen.add(c.hash));
  const currentHashes = new Set(chunks.map((c) => c.hash));

  // Embed + insert in batches so progress is visible and memory stays flat.
  const BATCH = 128;
  let embedded = 0;
  for (let i = 0; i < fresh.length; i += BATCH) {
    const batch = fresh.slice(i, i + BATCH);
    const vectors = await embed(batch.map(embeddingText), "document");
    const docs: ChunkDoc[] = batch.map((c, j) => ({ ...c, repoId: repo._id, embedding: vectors[j]!, commitSha: sha }));
    await collections.chunks().insertMany(docs, { ordered: false });
    embedded += batch.length;
    await setProgress(repo._id, { filesTotal: files.length, filesDone: files.length, chunksEmbedded: embedded });
  }

  const stale = [...existing].filter((h) => !currentHashes.has(h));
  if (stale.length) await collections.chunks().deleteMany({ repoId: repo._id, hash: { $in: stale } });

  logger.info({ repo: repo.fullName, sha, files: files.length, embedded, kept: chunks.length - fresh.length, deleted: stale.length }, "Index complete");
  return { sha, embedded, kept: chunks.length - fresh.length };
}

async function setProgress(repoId: ObjectId, progress: NonNullable<RepoDoc["progress"]>) {
  await collections.repos().updateOne({ _id: repoId }, { $set: { progress, updatedAt: new Date() } });
}
