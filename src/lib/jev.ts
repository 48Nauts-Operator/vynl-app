import { getSetting, getSettingOrEnv } from "@/lib/app-settings";
import { callJev, createCache, type JevQuestion, type JevResult } from "@/lib/jev-core";

export { choice, noul, score } from "@/lib/jev-core";
export type { JevAnswer, JevQuestion, JevResult } from "@/lib/jev-core";

/** Settings → Jev switch (app_settings), off by default. */
export const JEV_ENABLED_KEY = "jev_enabled";

export interface JevStatus {
  enabled: boolean;
  hasKey: boolean;
  /** Jev is used only when both are true. */
  active: boolean;
  model: string;
}

export function jevStatus(): JevStatus {
  const v = getSetting(JEV_ENABLED_KEY);
  const enabled = v === "1" || v === "true";
  const hasKey = !!getSettingOrEnv("typesafe_api_key", "TYPESAFE_API_KEY");
  return { enabled, hasKey, active: enabled && hasKey, model: process.env.JEV_MODEL || "jev-latest" };
}

// Successful answers per caller key; on globalThis so dev HMR keeps it.
const g = globalThis as unknown as { __vynlJevCache?: ReturnType<typeof createCache<JevResult>> };
const cache = (g.__vynlJevCache ??= createCache<JevResult>(500, 24 * 60 * 60 * 1000));

/**
 * Ask Jev. Returns `{ ok: false, reason: "disabled" }` when the Settings switch
 * is off, "no_key" without a key; callers then use their non-Jev behaviour.
 * `cacheKey` reuses a successful answer for 24 h (only metadata is ever sent).
 */
export async function askJev(
  state: unknown,
  questions: Record<string, JevQuestion>,
  opts: { cacheKey?: string; timeoutMs?: number; force?: boolean } = {}
): Promise<JevResult> {
  const status = jevStatus();
  if (!status.enabled && !opts.force) return { ok: false, reason: "disabled", latencyMs: 0 };
  if (opts.cacheKey) {
    const hit = cache.get(opts.cacheKey);
    if (hit) return hit;
  }
  const result = await callJev(
    {
      apiKey: getSettingOrEnv("typesafe_api_key", "TYPESAFE_API_KEY") || "",
      url: process.env.TYPESAFE_API_URL || "https://api.typesafe.ai/v1/systemone",
      model: status.model,
      timeoutMs: opts.timeoutMs ?? 2500,
    },
    state,
    questions
  );
  if (result.ok && opts.cacheKey) cache.set(opts.cacheKey, result);
  return result;
}
