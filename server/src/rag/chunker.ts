import { createHash } from "node:crypto";

/**
 * Code-aware chunker.
 *
 * Fixed-size character windows cut functions in half, which hurts retrieval:
 * the embedding of half a function matches neither question well. Instead we
 * split on top-level declaration boundaries (function/class/def/func/impl...)
 * and only fall back to line windows (with overlap) for very long blocks.
 * Every chunk carries its path and line range so answers can cite sources.
 */
export interface CodeChunk {
  path: string;
  language: string;
  startLine: number; // 1-based, inclusive
  endLine: number;
  symbol?: string;
  content: string;
  hash: string;
}

export interface ChunkOptions {
  maxLines: number;
  minLines: number;
  overlap: number;
}

const DEFAULTS: ChunkOptions = { maxLines: 80, minLines: 12, overlap: 8 };

const LANGUAGES: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", go: "go", rs: "rust", java: "java", kt: "kotlin", rb: "ruby", php: "php", cs: "csharp",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", swift: "swift", scala: "scala", sql: "sql", sh: "shell",
  md: "markdown", yml: "yaml", yaml: "yaml", json: "json", toml: "toml", tf: "terraform", prisma: "prisma",
  graphql: "graphql", proto: "protobuf", vue: "vue", svelte: "svelte", css: "css", scss: "css", html: "html",
};

/** Matches the start of a top-level declaration in most mainstream languages. */
const DECLARATION =
  /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|def|func|fn|impl|struct|trait|module|namespace|public|private|protected|static|abstract|@\w+|pub(?:\(crate\))?\s+fn)\b/;

const SYMBOL = /(?:function\*?|class|interface|type|enum|const|let|def|func|fn|struct|trait|impl)\s+([A-Za-z_$][\w$]*)/;

const IGNORED_DIRS = /(^|\/)(node_modules|dist|build|out|vendor|\.git|\.next|coverage|__pycache__|target|\.venv|venv)\//;
const IGNORED_FILES = /(\.min\.(js|css)|\.lock|-lock\.json|\.map|\.snap|\.svg|\.png|\.jpe?g|\.gif|\.ico|\.pdf|\.woff2?|\.ttf|\.zip|\.gz)$/i;

export function languageFor(path: string): string | undefined {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (/(^|\/)(Dockerfile|Makefile)$/.test(path)) return "config";
  return LANGUAGES[ext];
}

export function shouldIndex(path: string, sizeBytes: number): boolean {
  return sizeBytes > 0 && sizeBytes <= 200_000 && !IGNORED_DIRS.test(path) && !IGNORED_FILES.test(path) && languageFor(path) !== undefined;
}

export function hashChunk(path: string, content: string): string {
  return createHash("sha256").update(path).update("\0").update(content).digest("hex");
}

export function chunkFile(path: string, source: string, options: Partial<ChunkOptions> = {}): CodeChunk[] {
  const opts = { ...DEFAULTS, ...options };
  const language = languageFor(path) ?? "text";
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  if (lines.length === 0 || source.trim() === "") return [];

  // 1. Candidate split points: lines that start a top-level declaration.
  const boundaries = [0];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!/^\s/.test(line) && DECLARATION.test(line)) boundaries.push(i);
  }
  boundaries.push(lines.length);

  // 2. Merge small neighbouring blocks up to maxLines so chunks aren't tiny.
  const blocks: Array<[number, number]> = [];
  let start = 0;
  for (let b = 1; b < boundaries.length; b++) {
    const end = boundaries[b]!;
    const next = boundaries[b + 1];
    const size = end - start;
    const wouldBe = next !== undefined ? next - start : Infinity;
    if (size >= opts.minLines && (wouldBe > opts.maxLines || next === undefined)) {
      blocks.push([start, end]);
      start = end;
    } else if (next === undefined) {
      blocks.push([start, end]);
    }
  }

  // 3. Window any block that is still too long, with overlap for continuity.
  const chunks: CodeChunk[] = [];
  for (const [s, e] of blocks) {
    for (let w = s; w < e; w += opts.maxLines - opts.overlap) {
      const wEnd = Math.min(e, w + opts.maxLines);
      const content = lines.slice(w, wEnd).join("\n");
      if (content.trim()) {
        chunks.push({
          path,
          language,
          startLine: w + 1,
          endLine: wEnd,
          symbol: content.match(SYMBOL)?.[1],
          content,
          hash: hashChunk(path, content),
        });
      }
      if (wEnd === e) break;
    }
  }
  return chunks;
}

/** The text that gets embedded: path + symbol context helps "where is X handled?" queries. */
export function embeddingText(c: Pick<CodeChunk, "path" | "symbol" | "language" | "content">): string {
  return `File: ${c.path}\n${c.symbol ? `Symbol: ${c.symbol}\n` : ""}Language: ${c.language}\n\n${c.content}`;
}
