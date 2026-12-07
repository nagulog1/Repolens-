/**
 * Cheap deterministic pre-scan of added lines. These are passed to the LLM as
 * *hints* to confirm or discard, which makes reviews more consistent and cheaper
 * than asking the model to rediscover obvious patterns from scratch.
 */
export interface Hint {
  file: string;
  line: number;
  rule: string;
  category: "security" | "performance";
  snippet: string;
}

const RULES: Array<{ rule: string; category: Hint["category"]; re: RegExp }> = [
  { rule: "possible-hardcoded-secret", category: "security", re: /(api[_-]?key|secret|password|passwd|token|private[_-]?key)\s*[:=]\s*["'`][^"'`\s]{12,}["'`]/i },
  { rule: "aws-access-key", category: "security", re: /AKIA[0-9A-Z]{16}/ },
  { rule: "dynamic-code-eval", category: "security", re: /\b(eval|new Function)\s*\(/ },
  { rule: "shell-exec-with-interpolation", category: "security", re: /\b(exec|execSync|spawn|system|popen)\s*\([^)]*(\$\{|\+\s*\w|%s|f["'])/ },
  { rule: "sql-string-building", category: "security", re: /\b(SELECT|INSERT|UPDATE|DELETE)\b[^;]*(\$\{|"\s*\+|'\s*\+|%s|\.format\()/i },
  { rule: "dangerous-html", category: "security", re: /dangerouslySetInnerHTML|\.innerHTML\s*=/ },
  { rule: "tls-verification-disabled", category: "security", re: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|InsecureSkipVerify:\s*true/ },
  { rule: "weak-hash", category: "security", re: /createHash\(\s*["'](md5|sha1)["']|hashlib\.(md5|sha1)\(/ },
  { rule: "await-in-loop", category: "performance", re: /for\s*\(.*\)\s*\{?[^}]*\bawait\b|\.forEach\(\s*async/ },
  { rule: "sync-fs-io", category: "performance", re: /\b(readFileSync|writeFileSync|execSync)\b/ },
  { rule: "unbounded-query", category: "performance", re: /\.find\(\s*\{\s*\}\s*\)|SELECT \* FROM \w+\s*(;|$|["'`])/i },
];

/** Scan a unified-diff patch, reporting only on added lines with their new-file line numbers. */
export function scanPatch(file: string, patch: string): Hint[] {
  const hints: Hint[] = [];
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      const line = raw.slice(1);
      for (const r of RULES) if (r.re.test(line)) hints.push({ file, line: newLine, rule: r.rule, category: r.category, snippet: line.trim().slice(0, 160) });
      newLine++;
    } else if (!raw.startsWith("-")) {
      newLine++;
    }
  }
  return hints;
}
