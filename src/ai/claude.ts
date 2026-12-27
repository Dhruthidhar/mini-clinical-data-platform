import Anthropic from "@anthropic-ai/sdk";

/** Shared settings for every Claude call. The app works without Claude. */
export const claudeSettings = {
  model: "claude-opus-5-6",
  max_tokens: 16000,
  // If a safety check declines a request, the API retries it on another Claude model.
  betas: ["server-side-fallback-2026-07-01" as const],
  fallbacks: "default" as const,
};

/** Set ANTHROPIC_API_KEY, or USE_CLAUDE=1 if you signed in with `ant auth login`. */
export function claudeAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.USE_CLAUDE);
}

export const claude = () => new Anthropic({ timeout: 60_000 });
