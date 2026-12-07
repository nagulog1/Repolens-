import type { Repo } from "../lib/api";

export function StatusBadge({ repo }: { repo: Repo }) {
  const p = repo.progress;
  const label =
    repo.indexStatus === "indexing" && p
      ? p.filesDone < p.filesTotal
        ? `Reading files ${p.filesDone}/${p.filesTotal}`
        : `Embedding · ${p.chunksEmbedded} chunks`
      : repo.indexStatus;
  return <span className={`badge ${repo.indexStatus}`} title={repo.lastError}>{label}</span>;
}
