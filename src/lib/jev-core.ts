/**
 * Jev (TypeSafe System One) over plain HTTP. Pure: no DB, no settings, so it
 * can be tested with a stub fetch. src/lib/jev.ts adds settings and caching.
 * API: POST /v1/systemone (https://docs.typesafe.ai/api.md). The official SDK
 * needs Node 22; the Vynl image runs Node 20.
 */

export type JevQuestion =
  | { type: "choice"; instructions: string; criteria: Record<string, string | null> }
  | { type: "noul"; instructions: string }
  | { type: "score"; instructions: string; criteria: string[] };

export type JevAnswer =
  | { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: "noul"; noul: number }
  | { type: "score"; score: number; confidence: number; probabilities: Record<string, number> };

export type JevFailure = "disabled" | "no_key" | "timeout" | "http" | "transport" | "invalid_response";

export type JevResult =
  | { ok: true; answers: Record<string, JevAnswer>; model: string; latencyMs: number }
  | { ok: false; reason: JevFailure; status?: number; latencyMs: number };

export interface JevConfig {
  apiKey: string;
  url: string;
  model: string;
  timeoutMs: number;
}

export const choice = (instructions: string, criteria: Record<string, string | null>): JevQuestion => ({ type: "choice", instructions, criteria });
export const noul = (instructions: string): JevQuestion => ({ type: "noul", instructions });
export const score = (instructions: string, criteria: string[]): JevQuestion => ({ type: "score", instructions, criteria });

const isProb = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;

/** Check one answer against the question that asked it. */
export function validAnswer(q: JevQuestion, a: unknown): a is JevAnswer {
  if (!a || typeof a !== "object") return false;
  const r = a as Record<string, unknown>;
  if (r.type !== q.type) return false;
  if (q.type === "noul") return isProb(r.noul);
  if (!isProb(r.confidence) || !r.probabilities || typeof r.probabilities !== "object") return false;
  if (q.type === "choice") return typeof r.choice === "string" && r.choice in q.criteria;
  return typeof r.score === "number" && r.score >= 0 && r.score <= q.criteria.length - 1;
}

/** Ask Jev. Never throws: failures come back as `{ ok: false, reason }`. */
export async function callJev(
  config: JevConfig,
  state: unknown,
  questions: Record<string, JevQuestion>,
  fetchImpl: typeof fetch = fetch
): Promise<JevResult> {
  const started = Date.now();
  const fail = (reason: JevFailure, status?: number): JevResult => ({ ok: false, reason, status, latencyMs: Date.now() - started });
  if (!config.apiKey) return fail("no_key");

  try {
    const res = await fetchImpl(config.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: config.model, state, questions }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!res.ok) return fail("http", res.status);
    const body = (await res.json()) as { model?: unknown; answers?: Record<string, unknown> };
    const answers = body.answers ?? {};
    for (const [id, q] of Object.entries(questions)) {
      if (!validAnswer(q, answers[id])) return fail("invalid_response");
    }
    return {
      ok: true,
      answers: answers as Record<string, JevAnswer>,
      model: typeof body.model === "string" ? body.model : config.model,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const name = (err as Error)?.name;
    return fail(name === "TimeoutError" || name === "AbortError" ? "timeout" : "transport");
  }
}

/** Small TTL cache for successful results, keyed by the caller. */
export function createCache<T>(maxEntries: number, ttlMs: number, now: () => number = Date.now) {
  const map = new Map<string, { value: T; at: number }>();
  return {
    get(key: string): T | undefined {
      const hit = map.get(key);
      if (!hit) return undefined;
      if (now() - hit.at > ttlMs) {
        map.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T) {
      map.delete(key);
      map.set(key, { value, at: now() });
      if (map.size > maxEntries) map.delete(map.keys().next().value as string);
    },
    get size() {
      return map.size;
    },
  };
}
