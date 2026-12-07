import { useRef, useState } from "react";
import Markdown from "react-markdown";
import type { Repo, Source } from "../lib/api";
import { askStream } from "../lib/stream";

interface Turn {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  error?: string;
  streaming?: boolean;
}

const SUGGESTIONS = ["Give me a tour of the architecture.", "How does authentication work?", "Where are API routes defined?", "What should a new contributor read first?"];

export function Chat({ repo }: { repo: Repo }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const busy = turns.at(-1)?.streaming ?? false;
  const ready = repo.indexStatus === "ready";

  const patchLast = (fn: (t: Turn) => Turn) => setTurns((ts) => [...ts.slice(0, -1), fn(ts[ts.length - 1]!)]);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    const history = turns.filter((t) => !t.error).map(({ role, content }) => ({ role, content }));
    setTurns((ts) => [...ts, { role: "user", content: question }, { role: "assistant", content: "", streaming: true }]);
    setInput("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await askStream(
        repo.id,
        { question, history },
        {
          onSources: (sources) => patchLast((t) => ({ ...t, sources })),
          onDelta: (text) => patchLast((t) => ({ ...t, content: t.content + text })),
          onDone: () => patchLast((t) => ({ ...t, streaming: false })),
          onError: (message) => patchLast((t) => ({ ...t, streaming: false, error: message })),
        },
        ctrl.signal,
      );
    } catch (e) {
      const err = e as { name?: string; message: string; retryAfterSec?: number };
      const message = err.name === "AbortError" ? "Stopped." : err.retryAfterSec ? `Rate limit reached. Try again in ${err.retryAfterSec}s.` : err.message;
      patchLast((t) => ({ ...t, streaming: false, error: message }));
    } finally {
      patchLast((t) => ({ ...t, streaming: false }));
    }
  }

  const blobUrl = (s: Source) => `https://github.com/${repo.fullName}/blob/${repo.indexedSha ?? repo.defaultBranch}/${s.path}#L${s.startLine}-L${s.endLine}`;

  return (
    <div className="chat">
      {!ready && <p className="muted">Questions open up once indexing finishes.</p>}
      {turns.length === 0 && ready && (
        <div className="suggestions">
          {SUGGESTIONS.map((s) => (
            <button key={s} className="ghost" onClick={() => ask(s)}>{s}</button>
          ))}
        </div>
      )}
      <div className="turns">
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            {t.role === "assistant" && t.sources && t.sources.length > 0 && (
              <div className="sources">
                {t.sources.map((s) => (
                  <a key={`${s.path}:${s.startLine}`} href={blobUrl(s)} target="_blank" rel="noreferrer" className="chip">
                    {s.path}:{s.startLine}-{s.endLine}
                  </a>
                ))}
              </div>
            )}
            {t.role === "assistant" ? <Markdown>{t.content || (t.streaming ? "…" : "")}</Markdown> : <p>{t.content}</p>}
            {t.streaming && <span className="cursor" />}
            {t.error && <p className="error">{t.error}</p>}
          </div>
        ))}
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <textarea
          value={input}
          disabled={!ready}
          placeholder="Ask how something works, where it lives, or why it was built that way…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask(input);
            }
          }}
        />
        {busy ? (
          <button type="button" onClick={() => abortRef.current?.abort()}>Stop</button>
        ) : (
          <button className="primary" disabled={!ready || !input.trim()}>Ask</button>
        )}
      </form>
    </div>
  );
}
