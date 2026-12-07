import { Router } from "express";
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import { requireAuth } from "../auth/session.js";
import { anthropic, FALLBACK_BETA, model } from "../llm/claude.js";
import { ASK_SYSTEM, formatContext } from "../llm/prompts.js";
import { retrieve } from "../rag/retriever.js";
import { rateLimit } from "../ratelimit/middleware.js";
import { bucketStore, policies } from "../ratelimit/index.js";
import { SseStream } from "../lib/sse.js";
import { HttpError } from "../lib/errors.js";
import { loadOwnedRepo } from "./repos.js";

export const askRouter = Router();

const Body = z.object({
  question: z.string().min(3).max(4000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) }))
    .max(20)
    .default([]),
});

/**
 * POST /api/repos/:id/ask  ->  text/event-stream
 *
 * events:
 *   sources  {path,startLine,endLine,symbol}[]   (sent first, so the UI can show citations immediately)
 *   delta    {text}                               (token stream)
 *   done     {usage, stopReason}
 *   error    {message}
 *
 * The client disconnecting aborts the upstream model stream, so a closed tab
 * stops spending tokens.
 */
askRouter.post(
  "/:id/ask",
  requireAuth,
  rateLimit({ name: "ask", policy: policies.ask, store: bucketStore }),
  async (req, res) => {
    const repo = await loadOwnedRepo(req.user!._id, req.params.id as string);
    if (repo.indexStatus !== "ready") throw new HttpError(409, `Repository is ${repo.indexStatus}; try again once indexing finishes`);
    const { question, history } = Body.parse(req.body);

    // Retrieval query = last turn of context + the new question (handles follow-ups like "and where is it tested?").
    const lastAnswer = history.at(-1)?.content.slice(0, 1000) ?? "";
    const chunks = await retrieve(repo._id, `${lastAnswer}\n${question}`.trim(), { k: 10 });

    const sse = new SseStream(res);
    sse.send("sources", chunks.map(({ path, startLine, endLine, symbol, score }) => ({ path, startLine, endLine, symbol, score })));

    const messages: Anthropic.Beta.BetaMessageParam[] = [
      ...history.map((m) => ({ role: m.role, content: m.content })),
      {
        role: "user",
        content: `<repository name="${repo.fullName}" commit="${repo.indexedSha ?? "unknown"}"/>\n<retrieved_sources>\n${formatContext(chunks)}\n</retrieved_sources>\n\n<question>${question}</question>`,
      },
    ];

    const stream = anthropic().beta.messages.stream({
      model: model(),
      max_tokens: 64000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      // Stable system prompt is cached: only the retrieved sources + question change per call.
      system: [{ type: "text", text: ASK_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages,
    });

    res.on("close", () => {
      if (!stream.ended) stream.abort();
    });

    try {
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          sse.send("delta", { text: event.delta.text });
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") {
        sse.send("error", { message: "The model declined to answer this question. Try rephrasing it." });
      } else {
        sse.send("done", { stopReason: final.stop_reason, usage: final.usage, model: final.model });
      }
    } catch (err) {
      if (!sse.isClosed) sse.send("error", { message: "The answer stream failed. Please retry." });
      req.log.error({ err }, "ask stream failed");
    } finally {
      sse.close();
    }
  },
);
