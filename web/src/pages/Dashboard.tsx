import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, type AvailableRepo, type Repo } from "../lib/api";
import { StatusBadge } from "../components/StatusBadge";

export function Dashboard() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [available, setAvailable] = useState<AvailableRepo[] | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = () => api.repos().then(setRepos).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  // Poll while anything is indexing so progress updates live.
  useEffect(() => {
    if (!repos.some((r) => r.indexStatus === "indexing" || r.indexStatus === "pending")) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [repos]);

  const connected = new Set(repos.map((r) => r.fullName));
  const candidates = useMemo(
    () => (available ?? []).filter((r) => !connected.has(r.fullName) && r.fullName.toLowerCase().includes(filter.toLowerCase())).slice(0, 12),
    [available, filter, repos],
  );

  async function connect(fullName: string) {
    setError(null);
    try {
      await api.connect(fullName);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="stack">
      <section>
        <h2>Your repositories</h2>
        {repos.length === 0 && <p className="muted">No repositories connected yet. Add one below to start indexing.</p>}
        <ul className="cards">
          {repos.map((r) => (
            <li key={r.id} className="card">
              <Link to={`/repos/${r.id}`} className="title">{r.fullName}</Link>
              <div className="row">
                <StatusBadge repo={r} />
                <span className="muted small">{r.webhookInstalled ? "PR reviews on" : "Webhook not installed (needs admin)"}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Connect a repository</h2>
        {available === null ? (
          <button onClick={() => api.available().then(setAvailable).catch((e) => setError(e.message))}>Browse my GitHub repositories</button>
        ) : (
          <>
            <input placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <ul className="list">
              {candidates.map((r) => (
                <li key={r.githubRepoId}>
                  <div>
                    <strong>{r.fullName}</strong> {r.private && <span className="badge pending">private</span>}
                    <div className="muted small">{r.description ?? r.language ?? ""}</div>
                  </div>
                  <button onClick={() => connect(r.fullName)}>Connect</button>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </section>
    </div>
  );
}
