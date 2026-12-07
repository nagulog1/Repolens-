import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, type Repo } from "../lib/api";
import { StatusBadge } from "../components/StatusBadge";
import { Chat } from "../components/Chat";
import { Reviews } from "../components/Reviews";

export function RepoPage() {
  const { id } = useParams<{ id: string }>();
  const [repo, setRepo] = useState<Repo | null>(null);
  const [tab, setTab] = useState<"ask" | "reviews">("ask");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () =>
      api.repo(id).then((r) => {
        setRepo(r);
        if (r.indexStatus !== "ready" && r.indexStatus !== "failed") timer = setTimeout(poll, 3000);
      });
    poll();
    return () => clearTimeout(timer);
  }, [id]);

  if (!repo) return <p className="muted">Loading…</p>;

  return (
    <div className="stack">
      <div className="row spread">
        <div>
          <h2>{repo.fullName}</h2>
          <div className="row">
            <StatusBadge repo={repo} />
            {repo.indexedSha && <span className="muted small">indexed at {repo.indexedSha.slice(0, 7)}</span>}
          </div>
        </div>
        <button
          className="ghost"
          onClick={() =>
            api
              .reindex(repo.id)
              .then(() => setNote("Re-index queued."))
              .catch((e) => setNote(e.retryAfterSec ? `Rate limited. Try again in ${e.retryAfterSec}s.` : e.message))
          }
        >
          Re-index
        </button>
      </div>
      {note && <p className="muted small">{note}</p>}

      <nav className="tabs">
        <button className={tab === "ask" ? "active" : ""} onClick={() => setTab("ask")}>Ask the codebase</button>
        <button className={tab === "reviews" ? "active" : ""} onClick={() => setTab("reviews")}>PR reviews</button>
      </nav>
      {tab === "ask" ? <Chat repo={repo} /> : <Reviews repo={repo} />}
    </div>
  );
}
