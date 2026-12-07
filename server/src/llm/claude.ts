import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";

let client: Anthropic | undefined;
export function anthropic(): Anthropic {
  // Zero-arg constructor resolves ANTHROPIC_API_KEY (or an `ant auth login` profile).
  if (!client) client = new Anthropic({ maxRetries: 3 });
  return client;
}

export const model = () => config().CLAUDE_MODEL;

/**
 * Server-side fallback: if the model's safety classifier declines a benign
 * request (e.g. reviewing auth code can look "security-adjacent"), the API
 * re-runs it on Anthropic's recommended fallback model inside the same call.
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
