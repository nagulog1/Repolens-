import type { ObjectId } from "mongodb";
import { collections, type ChunkDoc } from "../db.js";
import { embedQuery } from "./embeddings.js";

export const VECTOR_INDEX = "chunk_embedding";

export type RetrievedChunk = Omit<ChunkDoc, "embedding"> & { score: number };

interface Options {
  k?: number;
  /** Exclude these paths (e.g. the files a PR already shows in its diff). */
  excludePaths?: string[];
}

/**
 * Hybrid retrieval: semantic ($vectorSearch) + lexical ($text) fused with
 * Reciprocal Rank Fusion. Vectors find "where is auth handled?"; the text index
 * finds exact identifiers like `verifyGithubSignature` that embeddings blur.
 */
export async function retrieve(repoId: ObjectId, query: string, opts: Options = {}): Promise<RetrievedChunk[]> {
  const k = opts.k ?? 8;
  const [semantic, lexical] = await Promise.all([vectorSearch(repoId, query, k * 3, opts.excludePaths), textSearch(repoId, query, k * 3, opts.excludePaths)]);
  return reciprocalRankFusion([semantic, lexical], k);
}

async function vectorSearch(repoId: ObjectId, query: string, limit: number, excludePaths: string[] = []): Promise<RetrievedChunk[]> {
  const queryVector = await embedQuery(query);
  return collections
    .chunks()
    .aggregate<RetrievedChunk>([
      {
        $vectorSearch: {
          index: VECTOR_INDEX,
          path: "embedding",
          queryVector,
          numCandidates: limit * 10,
          limit,
          // Pre-filter inside the ANN search so one repo never leaks into another's answers.
          filter: excludePaths.length ? { repoId, path: { $nin: excludePaths } } : { repoId },
        },
      },
      { $project: { embedding: 0, score: { $meta: "vectorSearchScore" } } },
    ])
    .toArray();
}

async function textSearch(repoId: ObjectId, query: string, limit: number, excludePaths: string[] = []): Promise<RetrievedChunk[]> {
  const filter = { repoId, $text: { $search: query }, ...(excludePaths.length ? { path: { $nin: excludePaths } } : {}) };
  return collections
    .chunks()
    .find(filter, { projection: { embedding: 0, score: { $meta: "textScore" } }, sort: { score: { $meta: "textScore" } }, limit })
    .toArray() as unknown as Promise<RetrievedChunk[]>;
}

/** RRF: score(d) = sum over lists of 1 / (k0 + rank). Robust to incomparable score scales. */
export function reciprocalRankFusion<T extends { hash: string }>(lists: T[][], k: number, k0 = 60): Array<T & { score: number }> {
  const scores = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const entry = scores.get(item.hash) ?? { item, score: 0 };
      entry.score += 1 / (k0 + rank + 1);
      scores.set(item.hash, entry);
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ item, score }) => ({ ...item, score }));
}
