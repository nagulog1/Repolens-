import type { NextFunction, Request, Response } from "express";
import { SignJWT, jwtVerify } from "jose";
import { config } from "../config.js";
import { collections, ObjectId, type UserDoc } from "../db.js";
import { decrypt } from "./crypto.js";
import { HttpError } from "../lib/errors.js";

const COOKIE = "repolens_session";
const secret = () => new TextEncoder().encode(config().SESSION_SECRET);

export async function setSession(res: Response, userId: string) {
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime("7d").sign(secret());
  res.cookie(COOKIE, jwt, {
    httpOnly: true,
    sameSite: "lax",
    secure: config().NODE_ENV === "production",
    maxAge: 7 * 24 * 3600 * 1000,
  });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE);
}

declare module "express-serve-static-core" {
  interface Request {
    user?: UserDoc;
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) throw new HttpError(401, "Not signed in");
  try {
    const { payload } = await jwtVerify(token, secret());
    const user = await collections.users().findOne({ _id: new ObjectId(payload.sub) });
    if (!user) throw new Error("unknown user");
    req.user = user;
  } catch {
    throw new HttpError(401, "Session expired");
  }
  next();
}

export function userToken(user: UserDoc): string {
  return decrypt(user.encryptedToken, config().TOKEN_ENCRYPTION_KEY);
}
