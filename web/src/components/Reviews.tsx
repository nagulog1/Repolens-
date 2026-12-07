import { useEffect, useState } from "react";
import { api, type Repo, type Review } from "../lib/api";

export function Reviews({ repo }: { repo: Repo }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [pr, setPr] = useState("");
  const [note, setNote] = useState<string | null>(null);

  const load = () => api.reviews(repo.id).then(setReviews);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [repo.id]);

  return (
    <div className="stack">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          api.requestReview(repo.id, Number(pr)).then(() => setNote(`Review of #${pr} queued.`), (err) => setNote(err.message));
        }}
      >
        <input placeholder="PR number" value={pr} onChange={(e) => setPr(e.target.value.replace(/\D/g, ""))} style={{ width: 140 }} />
        <button disabled={!pr}>Review now</button>
        <span className="muted small">{repo.webhookInstalled ? "New and updated PRs are reviewed automatically." : note}</span>
      </form>
      {reviews.length === 0 && <p className="muted">No reviews yet. Open a pull request on {repo.fullName} to trigger one.</p>}
      {reviews.map((r) => (
        <article key={r.id} className="card review">
          <header className="row spread">
            <strong>#{r.prNumber} {r.prTitle}</strong>
            <span className={`badge risk-${r.riskLevel ?? r.status}`}>{r.status === "done" ? `risk: ${r.riskLevel}` : r.status}</span>
          </header>
          {r.summary && <p>{r.summary}</p>}
          {r.error && <p className="error">{r.error}</p>}
          {r.findings?.map((f, i) => (
            <details key={i} className={`finding sev-${f.severity}`}>
              <summary>
                <span className={`badge sev-${f.severity}`}>{f.severity}</span> <span className="badge">{f.category}</span> {f.title}
                <span className="muted small"> {f.file}{f.line ? `:${f.line}` : ""}</span>
              </summary>
              <p>{f.explanation}</p>
              <p><strong>Suggestion:</strong> {f.suggestion}</p>
            </details>
          ))}
          {r.commentUrl && <a href={r.commentUrl} target="_blank" rel="noreferrer" className="small">View comment on GitHub →</a>}
        </article>
      ))}
    </div>
  );
}
