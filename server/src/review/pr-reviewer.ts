import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { collections, type Finding, type RepoDoc } from "../db.js";
import type { GitHub } from "../github/client.js";
import { anthropic, model } from "../llm/claude.js";
import { REVIEW_SYSTEM, formatContext } from "../llm/prompts.js";
import { retrieve } from "../rag/retriever.js";
import { scanPatch, type Hint } from "./heuristics.js";
import { logger } from "../lib/logger.js";

const MAX_DIFF_CHARS = 120_000;
const COMMENT_MARKER = "<!-- repolens-review -->";

const ReviewSchema = z.object({
  summary: z.string(),
  riskLevel: z.enum(["low", "medium", "high"]),
  findings: z.array(
    z.object({
      category: z.enum(["security", "performance", "correctness", "maintainability"]),
      severity: z.enum(["low", "medium", "high", "critical"]),
      file: z.string(),
      line: z.number().int().nullable(),
      title: z.string(),
      explanation: z.string(),
      suggestion: z.string(),
    }),
  ),
});

interface ReviewInput {
  repo: RepoDoc;
  prNumber: number;
}

/**
 * PR review pipeline:
 * 1. Pull the PR's changed files + patches from GitHub.
 * 2. Run deterministic heuristics over added lines (hints).
 * 3. Retrieve related code from the RAG index (callers, conventions) that is
 *    *not* in the diff, so the model can judge impact beyond the changed lines.
 * 4. Ask Claude for a schema-validated review (structured outputs).
 * 5. Upsert a single PR comment (edited on each push, not spammed).
 */
export async function reviewPullRequest(gh: GitHub, { repo, prNumber }: ReviewInput) {
  const [owner, name] = repo.fullName.split("/") as [string, string];
  const { data: pr } = await gh.pulls.get({ owner, repo: name, pull_number: prNumber });
  if (pr.draft) return;

  const reviewId = (
    await collections.reviews().insertOne({
      repoId: repo._id,
      prNumber,
      prTitle: pr.title,
      headSha: pr.head.sha,
      status: "running",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  ).insertedId;

  try {
    const files = await gh.paginate(gh.pulls.listFiles, { owner, repo: name, pull_number: prNumber, per_page: 100 });

    let diff = "";
    const hints: Hint[] = [];
    for (const f of files) {
      if (!f.patch) continue; // binary or too large for GitHub to inline
      hints.push(...scanPatch(f.filename, f.patch));
      const block = `### ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})\n\`\`\`diff\n${f.patch}\n\`\`\`\n`;
      if (diff.length + block.length > MAX_DIFF_CHARS) {
        diff += `\n_(diff truncated: ${files.length} files total; remaining files omitted)_\n`;
        break;
      }
      diff += block;
    }

    const changedPaths = files.map((f) => f.filename);
    const contextQuery = `${pr.title}\n${pr.body ?? ""}\nChanged files: ${changedPaths.join(", ")}`.slice(0, 4000);
    const related = repo.indexStatus === "ready" ? await retrieve(repo._id, contextQuery, { k: 8, excludePaths: changedPaths }) : [];

    const userContent = [
      `<pull_request number="${prNumber}" title="${escapeAttr(pr.title)}">\n${pr.body ?? "(no description)"}\n</pull_request>`,
      `<diff>\n${diff}\n</diff>`,
      `<static_analysis_hints>\n${hints.length ? hints.map((h) => `- ${h.file}:${h.line} [${h.category}/${h.rule}] ${h.snippet}`).join("\n") : "(none)"}\n</static_analysis_hints>`,
      `<related_repository_context>\n${related.length ? formatContext(related) : "(index not ready)"}\n</related_repository_context>`,
      "Review this pull request.",
    ].join("\n\n");

    const response = await anthropic().messages.parse({
      model: model(),
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: zodOutputFormat(ReviewSchema) },
      system: REVIEW_SYSTEM,
      messages: [{ role: "user", content: userContent }],
    });

    if (response.stop_reason === "refusal" || !response.parsed_output) {
      throw new Error(`Model returned no review (stop_reason=${response.stop_reason})`);
    }
    const review = response.parsed_output;
    const commentUrl = await upsertComment(gh, owner, name, prNumber, renderComment(review, pr.head.sha, repo.fullName));

    await collections.reviews().updateOne(
      { _id: reviewId },
      { $set: { status: "done", summary: review.summary, riskLevel: review.riskLevel, findings: review.findings as Finding[], commentUrl, updatedAt: new Date() } },
    );
    logger.info({ repo: repo.fullName, prNumber, findings: review.findings.length, usage: response.usage }, "PR reviewed");
  } catch (err) {
    await collections.reviews().updateOne({ _id: reviewId }, { $set: { status: "failed", error: String(err), updatedAt: new Date() } });
    throw err;
  }
}

async function upsertComment(gh: GitHub, owner: string, repo: string, issue_number: number, body: string): Promise<string> {
  const comments = await gh.paginate(gh.issues.listComments, { owner, repo, issue_number, per_page: 100 });
  const mine = comments.find((c) => c.body?.includes(COMMENT_MARKER));
  if (mine) {
    const { data } = await gh.issues.updateComment({ owner, repo, comment_id: mine.id, body });
    return data.html_url;
  }
  const { data } = await gh.issues.createComment({ owner, repo, issue_number, body });
  return data.html_url;
}

const SEVERITY_ICON: Record<Finding["severity"], string> = { critical: "🔴", high: "🟠", medium: "🟡", low: "⚪" };
const ORDER: Finding["severity"][] = ["critical", "high", "medium", "low"];

export function renderComment(review: z.infer<typeof ReviewSchema>, sha: string, fullName: string): string {
  const findings = [...review.findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const link = (f: Finding) => {
    const anchor = f.line ? `#L${f.line}` : "";
    return `[\`${f.file}${f.line ? `:${f.line}` : ""}\`](https://github.com/${fullName}/blob/${sha}/${f.file}${anchor})`;
  };
  const rows = findings.map(
    (f) =>
      `<details><summary>${SEVERITY_ICON[f.severity]} <b>${f.severity}</b> · ${f.category} · ${escapeHtml(f.title)}</summary>\n\n${link(f)}\n\n${f.explanation}\n\n**Suggestion:** ${f.suggestion}\n</details>`,
  );
  const counts = (cat: Finding["category"]) => findings.filter((f) => f.category === cat).length;
  return [
    COMMENT_MARKER,
    `## 🔍 RepoLens review — risk: **${review.riskLevel}**`,
    review.summary,
    `**Security:** ${counts("security")} · **Performance:** ${counts("performance")} · **Correctness:** ${counts("correctness")} · **Maintainability:** ${counts("maintainability")}`,
    rows.length ? rows.join("\n\n") : "_No issues found._",
    `<sub>Reviewed at ${sha.slice(0, 7)}. Updates automatically on new pushes.</sub>`,
  ].join("\n\n");
}

const escapeHtml = (s: string) => s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);
const escapeAttr = (s: string) => s.replace(/"/g, "&quot;");
