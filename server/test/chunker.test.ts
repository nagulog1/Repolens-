import { describe, expect, it } from "vitest";
import { chunkFile, shouldIndex, hashChunk } from "../src/rag/chunker.js";

const fn = (name: string, body = 20) => [`export function ${name}() {`, ...Array.from({ length: body }, (_, i) => `  const v${i} = ${i};`), "}"].join("\n");

describe("chunkFile", () => {
  it("splits on top-level declarations and keeps line ranges", () => {
    const src = [fn("alpha", 40), fn("beta", 40), fn("gamma", 40)].join("\n");
    const chunks = chunkFile("src/a.ts", src);
    expect(chunks.map((c) => c.symbol)).toEqual(["alpha", "beta", "gamma"]);
    expect(chunks[0]!.startLine).toBe(1);
    expect(chunks[1]!.startLine).toBe(43);
    expect(chunks.every((c) => c.language === "typescript")).toBe(true);
  });

  it("merges small neighbouring declarations into one chunk", () => {
    const src = [fn("a", 5), fn("b", 5), fn("c", 5)].join("\n");
    expect(chunkFile("x.ts", src)).toHaveLength(1);
  });

  it("windows very long blocks with overlap", () => {
    const chunks = chunkFile("big.py", fn("huge", 300), { maxLines: 80, overlap: 8 });
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks[1]!.startLine).toBe(73); // 80 - 8 + 1
  });

  it("hashes are stable and path-sensitive", () => {
    expect(hashChunk("a.ts", "x")).toBe(hashChunk("a.ts", "x"));
    expect(hashChunk("a.ts", "x")).not.toBe(hashChunk("b.ts", "x"));
  });
});

describe("shouldIndex", () => {
  it("skips vendored, generated, binary and huge files", () => {
    expect(shouldIndex("src/app.ts", 1000)).toBe(true);
    expect(shouldIndex("node_modules/x/index.js", 1000)).toBe(false);
    expect(shouldIndex("package-lock.json", 1000)).toBe(false);
    expect(shouldIndex("logo.png", 1000)).toBe(false);
    expect(shouldIndex("src/app.ts", 5_000_000)).toBe(false);
  });
});
