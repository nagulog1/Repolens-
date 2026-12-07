export interface Me { login: string; avatarUrl: string }
export interface Repo {
  id: string;
  fullName: string;
  defaultBranch: string;
  indexStatus: "pending" | "indexing" | "ready" | "failed";
  indexedSha?: string;
  progress?: { filesTotal: number; filesDone: number; chunksEmbedded: number };
  lastError?: string;
  webhookInstalled: boolean;
}
export interface AvailableRepo { githubRepoId: number; fullName: string; private: boolean; description: string | null; language: string | null }
export interface Finding {
  category: "security" | "performance" | "correctness" | "maintainability";
  severity: "low" | "medium" | "high" | "critical";
  file: string;
  line: number | null;
  title: string;
  explanation: string;
  suggestion: string;
}
export interface Review {
  id: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  status: "running" | "done" | "failed";
  summary?: string;
  riskLevel?: "low" | "medium" | "high";
  findings?: Finding[];
  commentUrl?: string;
  error?: string;
  createdAt: string;
}
export interface Source { path: string; startLine: number; endLine: number; symbol?: string }

export class ApiError extends Error {
  constructor(public status: number, message: string, public retryAfterSec?: number) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText, body.retryAfterSec);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  me: () => request<Me>("/auth/me"),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  repos: () => request<Repo[]>("/api/repos"),
  repo: (id: string) => request<Repo>(`/api/repos/${id}`),
  available: () => request<AvailableRepo[]>("/api/repos/available"),
  connect: (fullName: string) => request<Repo>("/api/repos", { method: "POST", body: JSON.stringify({ fullName }) }),
  reindex: (id: string) => request<{ queued: boolean }>(`/api/repos/${id}/reindex`, { method: "POST" }),
  reviews: (id: string) => request<Review[]>(`/api/repos/${id}/reviews`),
  requestReview: (id: string, pr: number) => request<{ queued: boolean }>(`/api/repos/${id}/pulls/${pr}/review`, { method: "POST" }),
};
