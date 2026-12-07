import { useEffect, useState } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { api, type Me } from "./lib/api";
import { Dashboard } from "./pages/Dashboard";
import { RepoPage } from "./pages/RepoPage";

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    api.me().then(setMe).catch(() => setMe(null));
  }, []);

  if (me === undefined) return <div className="center muted">Loading…</div>;
  if (me === null) return <Login />;

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">🔍 RepoLens</Link>
        <div className="user">
          <img src={me.avatarUrl} alt="" />
          <span>{me.login}</span>
          <button className="ghost" onClick={() => api.logout().then(() => setMe(null))}>Sign out</button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/repos/:id" element={<RepoPage />} />
        </Routes>
      </main>
    </div>
  );
}

function Login() {
  return (
    <div className="center login">
      <h1>🔍 RepoLens</h1>
      <p className="muted">Ask questions about any codebase, and get automatic pull-request reviews that flag security and performance issues.</p>
      <a className="button primary" href="/auth/github">Sign in with GitHub</a>
    </div>
  );
}
