import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify GitHub's X-Hub-Signature-256 header against the *raw* request body.
 * Must run before JSON parsing: re-serialized JSON will not match byte-for-byte.
 * Uses a constant-time comparison so the secret can't be recovered by timing.
 */
export function verifyGithubSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"), "utf8");
  const received = Buffer.from(signatureHeader, "utf8");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export const SUPPORTED_EVENTS = ["ping", "push", "pull_request"] as const;
export const REVIEWABLE_PR_ACTIONS = new Set(["opened", "synchronize", "reopened", "ready_for_review"]);
