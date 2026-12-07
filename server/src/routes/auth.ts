import { Router } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { collections } from "../db.js";
import { encrypt } from "../auth/crypto.js";
import { clearSession, requireAuth, setSession } from "../auth/session.js";
import { githubClient } from "../github/client.js";
import { HttpError } from "../lib/errors.js";

/**
 * GitHub OAuth (authorization-code flow) with a CSRF `state` cookie.
 * Scopes: `repo` to read private code, `admin:repo_hook` to install the
 * webhook that triggers PR reviews and re-indexing.
 */
export const authRouter = Router();
const SCOPES = "read:user repo admin:repo_hook";

authRouter.get("/github", (_req, res) => {
  const state = randomBytes(16).toString("hex");
  res.cookie("oauth_state", state, { httpOnly: true, sameSite: "lax", maxAge: 10 * 60_000, secure: config().NODE_ENV === "production" });
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config().GITHUB_CLIENT_ID);
  url.searchParams.set("redirect_uri", `${publicBase()}/auth/github/callback`);
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", state);
  res.redirect(url.toString());
});

authRouter.get("/github/callback", async (req, res) => {
  const { code, state } = req.query as Record<string, string | undefined>;
  const expected = req.cookies?.oauth_state as string | undefined;
  res.clearCookie("oauth_state");
  if (!code || !state || !expected || state.length !== expected.length || !timingSafeEqual(Buffer.from(state), Buffer.from(expected))) {
    throw new HttpError(400, "Invalid OAuth state");
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: config().GITHUB_CLIENT_ID, client_secret: config().GITHUB_CLIENT_SECRET, code }),
  });
  const token = (await tokenRes.json()) as { access_token?: string; error_description?: string };
  if (!token.access_token) throw new HttpError(401, token.error_description ?? "GitHub sign-in failed");

  const { data: gh } = await githubClient(token.access_token).users.getAuthenticated();
  const now = new Date();
  const user = await collections.users().findOneAndUpdate(
    { githubId: gh.id },
    {
      $set: { login: gh.login, avatarUrl: gh.avatar_url, encryptedToken: encrypt(token.access_token, config().TOKEN_ENCRYPTION_KEY), updatedAt: now },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );
  await setSession(res, user!._id.toHexString());
  res.redirect(config().WEB_URL);
});

authRouter.post("/logout", (_req, res) => {
  clearSession(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ login: req.user!.login, avatarUrl: req.user!.avatarUrl });
});

// In dev the React app proxies /auth, so the callback must point at the server's own port.
function publicBase() {
  return config().NODE_ENV === "production" ? config().PUBLIC_URL : `http://localhost:${config().PORT}`;
}
