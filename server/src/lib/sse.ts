import type { Response } from "express";

/**
 * Minimal Server-Sent Events writer.
 * We use SSE over a POST (read with fetch + ReadableStream on the client) so the
 * question can be sent in the body, and so the stream is plain HTTP that passes
 * through proxies and load balancers.
 */
export class SseStream {
  private closed = false;
  private heartbeat: NodeJS.Timeout;

  constructor(private res: Response) {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no"); // disable nginx buffering
    res.flushHeaders();
    // Comment lines keep idle connections alive through proxies while the model thinks.
    this.heartbeat = setInterval(() => this.write(": ping\n\n"), 15_000);
    res.on("close", () => this.close());
  }

  get isClosed() {
    return this.closed;
  }

  send(event: string, data: unknown) {
    this.write(formatSseEvent(event, data));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.res.end();
  }

  private write(chunk: string) {
    if (!this.closed) this.res.write(chunk);
  }
}

export function formatSseEvent(event: string, data: unknown): string {
  const payload = JSON.stringify(data);
  return `event: ${event}\ndata: ${payload}\n\n`;
}
