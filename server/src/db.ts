import { MongoClient, type Db, type Collection, ObjectId } from "mongodb";
import { config } from "./config.js";

export interface UserDoc {
  _id: ObjectId;
  githubId: number;
  login: string;
  avatarUrl: string;
  /** AES-256-GCM encrypted GitHub OAuth token. Never leaves the server. */
  encryptedToken: string;
  createdAt: Date;
  updatedAt: Date;
}

export type IndexStatus = "pending" | "indexing" | "ready" | "failed";

export interface RepoDoc {
  _id: ObjectId;
  ownerUserId: ObjectId;
  githubRepoId: number;
  fullName: string; // owner/name
  defaultBranch: string;
  webhookId?: number;
  indexStatus: IndexStatus;
  indexedSha?: string;
  progress?: { filesTotal: number; filesDone: number; chunksEmbedded: number };
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChunkDoc {
  _id?: ObjectId;
  repoId: ObjectId;
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  content: string;
  /** sha256(path + content): lets re-indexing skip unchanged chunks (no re-embedding cost). */
  hash: string;
  embedding: number[];
  commitSha: string;
}

export interface Finding {
  category: "security" | "performance" | "correctness" | "maintainability";
  severity: "low" | "medium" | "high" | "critical";
  file: string;
  line: number | null;
  title: string;
  explanation: string;
  suggestion: string;
}

export interface ReviewDoc {
  _id?: ObjectId;
  repoId: ObjectId;
  prNumber: number;
  prTitle: string;
  headSha: string;
  status: "running" | "done" | "failed";
  summary?: string;
  riskLevel?: "low" | "medium" | "high";
  findings?: Finding[];
  commentUrl?: string;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

let client: MongoClient | undefined;
let db: Db | undefined;

export async function connectDb(): Promise<Db> {
  if (db) return db;
  client = new MongoClient(config().MONGODB_URI);
  await client.connect();
  db = client.db(config().MONGODB_DB);
  await ensureIndexes(db);
  return db;
}

export function getDb(): Db {
  if (!db) throw new Error("DB not connected");
  return db;
}

export const collections = {
  users: (): Collection<UserDoc> => getDb().collection("users"),
  repos: (): Collection<RepoDoc> => getDb().collection("repos"),
  chunks: (): Collection<ChunkDoc> => getDb().collection("chunks"),
  reviews: (): Collection<ReviewDoc> => getDb().collection("reviews"),
  webhookDeliveries: () => getDb().collection<{ _id: string; event: string; receivedAt: Date }>("webhook_deliveries"),
};

async function ensureIndexes(d: Db) {
  await d.collection("users").createIndex({ githubId: 1 }, { unique: true });
  await d.collection("repos").createIndex({ githubRepoId: 1 }, { unique: true });
  await d.collection("chunks").createIndex({ repoId: 1, hash: 1 });
  await d.collection("chunks").createIndex({ repoId: 1, path: 1 });
  // Lexical half of hybrid retrieval (see rag/retriever.ts).
  await d.collection("chunks").createIndex({ content: "text", path: "text", symbol: "text" }, { name: "chunk_text" });
  await d.collection("reviews").createIndex({ repoId: 1, createdAt: -1 });
  // Webhook idempotency: GitHub redelivers on timeouts; remember delivery ids for 7 days.
  await d.collection("webhook_deliveries").createIndex({ receivedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
  await d.collection("rate_limits").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await d.collection("jobs").createIndex({ status: 1, runAt: 1 });
  await d.collection("jobs").createIndex({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["queued", "running"] } } });
}

export async function closeDb() {
  await client?.close();
  client = undefined;
  db = undefined;
}

export { ObjectId };
