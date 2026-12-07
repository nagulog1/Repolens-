import { Octokit } from "@octokit/rest";
import { throttling } from "@octokit/plugin-throttling";
import { retry } from "@octokit/plugin-retry";
import { logger } from "../lib/logger.js";

/**
 * Octokit with GitHub's own rate limits respected: the throttling plugin reads
 * x-ratelimit-* / retry-after headers and backs off on primary and secondary
 * limits instead of failing an indexing run halfway through.
 */
const ThrottledOctokit = Octokit.plugin(throttling, retry);

export type GitHub = InstanceType<typeof ThrottledOctokit>;

export function githubClient(token: string): GitHub {
  return new ThrottledOctokit({
    auth: token,
    userAgent: "repolens",
    throttle: {
      onRateLimit: (retryAfter: number, options: { url?: string }, _octokit: unknown, retryCount: number) => {
        logger.warn({ retryAfter, url: options.url }, "GitHub primary rate limit hit");
        return retryCount < 2; // retry twice, then surface the error
      },
      onSecondaryRateLimit: (retryAfter: number, options: { url?: string }) => {
        logger.warn({ retryAfter, url: options.url }, "GitHub secondary rate limit hit");
        return true;
      },
    },
  });
}
