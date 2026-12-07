import { describe, expect, it } from "vitest";
import { scanPatch } from "../src/review/heuristics.js";
import { reciprocalRankFusion } from "../src/rag/retriever.js";
import { formatSseEvent } from "../src/lib/sse.js";

describe("scanPatch", () => {
  const patch = [
    "@@ -10,3 +10,5 @@ export function q() {",
    " const a = 1;",
    '+const apiKey = "sk_live_abcdefghijklmnop";',
    "-old line",
    "+db.query(`SELECT * FROM users WHERE id = ${id}`);",
    " return a;",
  ].join("\n");

  it("flags added lines with new-file line numbers", () => {
    const hints = scanPatch("src/q.ts", patch);
    expect(hints.map((h) => [h.rule, h.line])).toEqual([
      ["possible-hardcoded-secret", 11],
      ["sql-string-building", 12],
    ]);
  });
});

describe("reciprocalRankFusion", () => {
  it("rewards items ranked well in both lists", () => {
    const fused = reciprocalRankFusion([[{ hash: "a" }, { hash: "b" }, { hash: "c" }], [{ hash: "b" }, { hash: "d" }]], 3);
    expect(fused[0]!.hash).toBe("b");
    expect(fused.map((f) => f.hash)).toContain("a");
  });
});

describe("formatSseEvent", () => {
  it("serialises one event per frame", () => {
    expect(formatSseEvent("delta", { text: "hi\nthere" })).toBe('event: delta\ndata: {"text":"hi\\nthere"}\n\n');
  });
});
