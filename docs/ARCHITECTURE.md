# Architecture & MVP plan

## Goals
1. A new developer can connect a repo and get useful, cited answers about its structure within minutes.
2. Every PR gets a fast, low-noise review that surfaces security and performance risks.
3. Costs stay bounded: no unbounded LLM spend from a busy repo or an abusive client.

## Key decisions

**Node/TypeScript backend, not Python.** One language across client and server, first-class GitHub (Octokit) and Anthropic SDKs, and streaming is natural in Node. Nothing here needs Python's ML stack because embeddings and generation are API calls.

**MongoDB Atlas Vector Search.** Chunks, metadata, and vectors live in one document, so vector search can pre-filter by `repoId` inside the ANN query (tenant isolation) and the same collection carries a `$text` index for hybrid search. The `mongodb-atlas-local` Docker image gives the same `$vectorSearch` API locally.

**Hybrid retrieval with RRF.** Embeddings are good at intent ("where do we handle retries?") and weak at exact identifiers (`verifyGithubSignature`). Running both and fusing ranks with Reciprocal Rank Fusion needs no score calibration and is robust.

**Chunking on declaration boundaries.** Splitting mid-function hurts retrieval. The chunker splits at top-level declarations, merges small neighbours, and windows only oversized blocks (with overlap). Each chunk is embedded with its path and symbol as a header.

**Incremental indexing.** Each chunk's id is `sha256(path, content)`. Re-indexing diffs hashes: unchanged chunks are kept, new ones embedded, missing ones deleted. A push that touches two files re-embeds only those chunks.

**Webhooks never do work inline.** GitHub expects a response in 10 s and retries otherwise. The handler verifies, dedupes by delivery id, enqueues, and returns 202. A Mongo-backed queue gives durability without adding Redis: atomic claim, leases for crash recovery, retries with backoff, and a partial unique index on `dedupeKey` to coalesce bursts.

**Rate limiting as a cost control.** Token buckets per user (questions), per IP (API, webhook), and per repo (PR reviews). The Mongo store performs refill-and-spend in one atomic pipeline update, so it's correct across multiple API instances.

**Streaming over SSE on POST.** WebSockets would be overkill for one-way token streams. SSE is plain HTTP (works through proxies and load balancers), and the client reads it from `fetch` so the question goes in a POST body. Sources are sent before the first token, so the UI shows citations immediately.

**Structured review output.** The reviewer asks Claude for JSON validated against a Zod schema (summary, risk level, findings with category/severity/file/line). That makes the UI and the PR comment deterministic to render and makes reviews easy to store and query.

## MVP scope (this scaffold)
- [x] GitHub OAuth sign-in, encrypted token storage
- [x] Connect repo → auto-install webhook → initial index with live progress
- [x] Ask questions with streamed, cited answers and multi-turn follow-ups
- [x] Auto PR review on open/synchronize, comment upserted on GitHub, history in the UI
- [x] Incremental re-index on push to default branch
- [x] Rate limiting tiers, GitHub API throttling
- [x] Unit tests for the core algorithms

## Roadmap (good next steps)
1. **Inline review comments** on specific diff lines (Pulls review API) in addition to the summary.
2. **Evaluation harness**: a fixed set of questions per sample repo with expected source files; track retrieval recall@k and answer groundedness across changes.
3. **GitHub App** instead of OAuth App: per-installation tokens, finer permissions, org-wide installs.
4. **Reranking** retrieved chunks with a reranker model before generation.
5. **Repo map**: a generated overview (directory summaries, entry points) used as always-on context for "tour" questions.
6. **Deploy**: API on Render/Fly/Railway, web on Vercel, Atlas M0 free cluster; add OpenTelemetry tracing for latency per pipeline stage.
