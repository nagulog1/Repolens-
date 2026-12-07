# 🔍 RepoLens — AI codebase onboarding & PR reviewer

RepoLens connects to a GitHub repository with OAuth, indexes the code into a vector database, and then:

- **answers architecture questions** ("how does auth work?", "where are webhooks handled?") with streamed, source-cited answers, and
- **reviews every pull request automatically**, posting a summary comment that flags security and performance issues.

**Stack:** TypeScript · React (Vite) · Node.js (Express 5) · GitHub OAuth + Webhooks · MongoDB Atlas Vector Search · Voyage `voyage-code-3` embeddings · Claude (Anthropic API)

```
            ┌────────────── React (Vite) ───────────────┐
            │ Repo dashboard · Streaming chat · Reviews │
            └───────────────┬───────────────────────────┘
               fetch + SSE  │ cookies (JWT session)
┌───────────────────────────▼────────────────────────────────────────┐
│ Express API                                                        │
│  /auth/github  OAuth code flow ─ token AES-256-GCM encrypted at rest│
│  /api/*        token-bucket rate limits (per user / IP / repo)      │
│  /api/repos/:id/ask   hybrid retrieval ─► Claude stream ─► SSE      │
│  /webhooks/github     HMAC verify ─► dedupe ─► enqueue ─► 202       │
└───────┬───────────────────────────────┬────────────────────────────┘
        │ durable job queue (Mongo)     │
┌───────▼─────────┐            ┌────────▼──────────┐
│ index_repo      │            │ review_pr         │
│ tree→chunk→embed│            │ diff + heuristics │
│ (incremental)   │            │ + RAG context ──► │ Claude (structured output)
└───────┬─────────┘            └────────┬──────────┘ ──► PR comment (upserted)
        ▼                               ▼
   MongoDB Atlas: chunks (vector + text index), repos, reviews, jobs, rate_limits
```

## Resume highlights (and where to find them)

| Highlight | What it does | Code |
|---|---|---|
| **RAG pipeline** | Code-aware chunking on declaration boundaries, `voyage-code-3` embeddings with query/document input types, **incremental re-indexing by content hash** (only changed chunks are re-embedded), and **hybrid retrieval**: Atlas `$vectorSearch` + Mongo `$text` fused with Reciprocal Rank Fusion. Answers cite `path:line` ranges. | [`chunker.ts`](server/src/rag/chunker.ts), [`indexer.ts`](server/src/rag/indexer.ts), [`retriever.ts`](server/src/rag/retriever.ts) |
| **GitHub webhook integration** | Webhook installed automatically on connect. HMAC-SHA256 verified over the raw body with a constant-time compare, idempotent by `X-GitHub-Delivery` (TTL collection), answers in <10 s and hands work to a **durable Mongo job queue** with leases, retries, exponential backoff, and per-PR **debounce + dedupe** (a burst of pushes yields one review). Pushes to the default branch trigger an incremental re-index. | [`webhooks.ts` route](server/src/routes/webhooks.ts), [`github/webhooks.ts`](server/src/github/webhooks.ts), [`jobs/queue.ts`](server/src/jobs/queue.ts) |
| **Rate limiting** | Token bucket with weighted costs, implemented twice behind one interface: in-memory for tests, and **distributed via one atomic MongoDB aggregation-pipeline update** (no read-modify-write race, works across instances, no Redis). Tiered policies (API, LLM questions, re-index, per-repo PR-review budget, public webhook per IP), standard `RateLimit-*`/`Retry-After` headers. Outbound GitHub calls respect GitHub's limits via Octokit throttling. | [`token-bucket.ts`](server/src/ratelimit/token-bucket.ts), [`ratelimit/index.ts`](server/src/ratelimit/index.ts), [`github/client.ts`](server/src/github/client.ts) |
| **Streaming responses** | Claude's token stream is relayed over **Server-Sent Events on a POST**: sources first, then deltas, then usage. Heartbeats keep proxies open; **client disconnect aborts the upstream LLM call** so closed tabs stop spending tokens. The React client parses SSE frames from `fetch`'s `ReadableStream` and supports Stop. | [`routes/ask.ts`](server/src/routes/ask.ts), [`lib/sse.ts`](server/src/lib/sse.ts), [`web/src/lib/stream.ts`](web/src/lib/stream.ts) |
| **AI PR review** | Diff + deterministic security/perf heuristics (secrets, SQL/shell injection, `eval`, disabled TLS, `await` in loops…) + RAG context from *outside* the diff → Claude with **schema-validated structured output** → one PR comment that's edited in place on every push. | [`pr-reviewer.ts`](server/src/review/pr-reviewer.ts), [`heuristics.ts`](server/src/review/heuristics.ts) |

Suggested resume bullets:

- Built an AI codebase assistant (TypeScript, React, Node.js, MongoDB Atlas Vector Search) that indexes GitHub repos into a hybrid vector + keyword RAG pipeline and streams source-cited answers over SSE.
- Integrated GitHub OAuth and webhooks with HMAC verification, idempotent delivery handling, and a durable job queue with retries and debouncing to auto-review pull requests for security and performance issues.
- Designed a distributed token-bucket rate limiter using atomic MongoDB pipeline updates, with tiered per-user, per-IP, and per-repo budgets to cap LLM spend.
- Cut re-indexing cost by hashing code chunks so only changed code is re-embedded on each push.

## Running locally

Prerequisites: Node 20+, Docker, a [GitHub OAuth App](https://github.com/settings/developers), an Anthropic API key, a Voyage AI key, and a tunnel (ngrok / cloudflared) so GitHub can reach your webhook.

```bash
cp .env.example .env            # fill in the values
docker compose up -d            # MongoDB with Atlas Vector Search (atlas-local image)
npm install
npm run create-index --workspace server   # creates the vector search index once
npm run dev                     # API on :4000, web on :5173
npm test                        # unit tests (chunker, HMAC, rate limiter, heuristics, RRF, SSE)
```

GitHub OAuth App settings: homepage `http://localhost:5173`, callback `http://localhost:4000/auth/github/callback`.
Set `PUBLIC_URL` to your tunnel URL; connecting a repo you admin installs a webhook pointing at `${PUBLIC_URL}/webhooks/github`.

To use Atlas cloud instead of Docker, put your Atlas connection string in `MONGODB_URI` and run the same `create-index` script.

## Project layout

```
server/src
  auth/        OAuth session (JWT cookie), token encryption
  github/      Octokit with throttling, webhook signature verification
  rag/         chunker, embeddings, incremental indexer, hybrid retriever
  llm/         Claude client, prompts
  review/      PR reviewer, static heuristics
  ratelimit/   token bucket (memory + Mongo), middleware, policies
  jobs/        durable queue + handlers
  routes/      auth, repos, ask (SSE), webhooks
web/src        React app: dashboard, streaming chat, review list
docs/          architecture notes and roadmap
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design decisions and the roadmap.
