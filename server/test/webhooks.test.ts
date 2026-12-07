import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyGithubSignature } from "../src/github/webhooks.js";

const secret = "s3cret-s3cret-s3cret";
const body = Buffer.from(JSON.stringify({ action: "opened", number: 7 }));
const sign = (b: Buffer, s = secret) => "sha256=" + createHmac("sha256", s).update(b).digest("hex");

describe("verifyGithubSignature", () => {
  it("accepts a valid signature", () => {
    expect(verifyGithubSignature(body, sign(body), secret)).toBe(true);
  });
  it("rejects a wrong secret, a tampered body, and missing/malformed headers", () => {
    expect(verifyGithubSignature(body, sign(body, "other-secret-value"), secret)).toBe(false);
    expect(verifyGithubSignature(Buffer.from(body.toString() + " "), sign(body), secret)).toBe(false);
    expect(verifyGithubSignature(body, undefined, secret)).toBe(false);
    expect(verifyGithubSignature(body, "sha1=abc", secret)).toBe(false);
  });
});
