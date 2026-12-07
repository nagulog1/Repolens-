import { ApiError, type Source } from "./api";

export interface AskHandlers {
  onSources(sources: Source[]): void;
  onDelta(text: string): void;
  onDone(info: { stopReason: string; usage: Record<string, number> }): void;
  onError(message: string): void;
}

/**
 * Reads the server's text/event-stream response from a POST.
 * (EventSource only supports GET, so we parse SSE frames off fetch's ReadableStream.)
 */
export async function askStream(
  repoId: string,
  body: { question: string; history: Array<{ role: "user" | "assistant"; content: string }> },
  handlers: AskHandlers,
  signal: AbortSignal,
) {
  const res = await fetch(`/api/repos/${repoId}/ask`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(res.status, err.error ?? res.statusText, err.retryAfterSec);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      dispatch(frame, handlers);
    }
  }
}

function dispatch(frame: string, h: AskHandlers) {
  let event = "message";
  let data = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue; // heartbeat comment
    if (line.startsWith("event: ")) event = line.slice(7);
    else if (line.startsWith("data: ")) data += line.slice(6);
  }
  if (!data) return;
  const payload = JSON.parse(data);
  if (event === "sources") h.onSources(payload);
  else if (event === "delta") h.onDelta(payload.text);
  else if (event === "done") h.onDone(payload);
  else if (event === "error") h.onError(payload.message);
}
