/**
 * VYNL-13: Jev track features, db side. Question building and answer reading
 * live in the pure module ./track-features.ts. The LLM analysis in
 * ./audio-analysis.ts is unchanged and separate.
 */
import { db } from "@/lib/db";
import { askJev, type JevResult } from "@/lib/jev";
import { sql } from "drizzle-orm";
import {
  FEATURE_BATCH_SIZE,
  FEATURE_TIMEOUT_MS,
  UPSERT_JEV_SQL,
  featureQuestions,
  readFeatures,
  upsertParams,
  type FeatureTrack,
  type JevFeatures,
} from "@/lib/track-features";

type Failure = Extract<JevResult, { ok: false }>["reason"];

/** Ask Jev about tracks in batches. Never throws; failed batches are listed. */
export async function rateTracks(
  list: FeatureTrack[],
  opts: { concurrency?: number; shouldStop?: () => boolean; timeoutMs?: number } = {}
): Promise<{ features: JevFeatures[]; failures: { trackIds: number[]; reason: Failure; status?: number }[] }> {
  const batches: FeatureTrack[][] = [];
  for (let i = 0; i < list.length; i += FEATURE_BATCH_SIZE) batches.push(list.slice(i, i + FEATURE_BATCH_SIZE));
  const features: JevFeatures[] = [];
  const failures: { trackIds: number[]; reason: Failure; status?: number }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < batches.length && !opts.shouldStop?.()) {
      const batch = batches[next++];
      const { state, questions } = featureQuestions(batch);
      const res = await askJev(state, questions, { timeoutMs: opts.timeoutMs ?? FEATURE_TIMEOUT_MS });
      if (res.ok) features.push(...readFeatures(res.answers, batch));
      else failures.push({ trackIds: batch.map((t) => t.id), reason: res.reason, status: res.status });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 1) }, worker));
  return { features, failures };
}

/** Write Jev rows. Rows from audio analysis or manual edits are skipped by the SQL itself. */
export function storeFeatures(features: JevFeatures[]): number {
  const stmt = db.$client.prepare(UPSERT_JEV_SQL);
  let written = 0;
  db.$client.transaction(() => {
    for (const f of features) written += stmt.run(...upsertParams(f)).changes;
  })();
  return written;
}

export interface StoredFeatures {
  trackId: number;
  analysisMethod: string;
  bpm: number | null;
  energy: number | null;
  danceability: number | null;
  genreRefined: string | null;
  mood: string | null;
  beat: string | null;
  styleTags: string[] | null;
  confidence: number | null;
}

export function storedFeatures(ids: number[]): Map<number, StoredFeatures> {
  if (ids.length === 0) return new Map();
  const rows = db.all<Omit<StoredFeatures, "styleTags"> & { styleTags: string | null }>(sql`
    SELECT track_id AS trackId, analysis_method AS analysisMethod, bpm, energy, danceability,
           genre_refined AS genreRefined, mood, beat, style_tags AS styleTags, confidence
    FROM track_audio_features WHERE track_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  return new Map(
    rows.map((r) => {
      let tags: string[] | null = null;
      try {
        tags = r.styleTags ? JSON.parse(r.styleTags) : null;
      } catch {
        tags = null;
      }
      return [r.trackId, { ...r, styleTags: tags }];
    })
  );
}

export function tracksById(ids: number[]): FeatureTrack[] {
  if (ids.length === 0) return [];
  return db.all<FeatureTrack>(sql`
    SELECT id, title, artist, album, genre, year FROM tracks
    WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
}

/** Most-played tracks (listening_history, all time), for the shadow sample. */
export function mostPlayedTracks(limit: number): (FeatureTrack & { plays: number })[] {
  return db.all<FeatureTrack & { plays: number }>(sql`
    SELECT t.id, t.title, t.artist, t.album, t.genre, t.year, COUNT(h.id) AS plays
    FROM listening_history h JOIN tracks t ON t.id = h.track_id
    GROUP BY t.id ORDER BY plays DESC, t.id LIMIT ${limit}`);
}

/** Tracks a full run would rate: no feature row yet, or only an LLM guess. */
export function fullRunCandidates(): FeatureTrack[] {
  return db.all<FeatureTrack>(sql`
    SELECT t.id, t.title, t.artist, t.album, t.genre, t.year
    FROM tracks t LEFT JOIN track_audio_features f ON f.track_id = t.id
    WHERE f.id IS NULL OR f.analysis_method = 'llm'
    ORDER BY t.id`);
}

export function methodCounts(): Record<string, number> {
  const rows = db.all<{ method: string; n: number }>(sql`
    SELECT analysis_method AS method, COUNT(*) AS n FROM track_audio_features GROUP BY analysis_method`);
  return Object.fromEntries(rows.map((r) => [r.method, r.n]));
}

// ---------- Full run (background job) ----------

interface FullRunJob {
  status: "running" | "complete" | "cancelled" | "error";
  total: number;
  processed: number;
  written: number;
  unknown: number;
  failedBatches: number;
  lastFailure: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const g = globalThis as typeof globalThis & { __vynlJevFeatureJob?: FullRunJob; __vynlJevFeatureCancel?: boolean };

export const getFullRunJob = (): FullRunJob | null => g.__vynlJevFeatureJob ?? null;
export const cancelFullRun = () => {
  g.__vynlJevFeatureCancel = true;
};

/** Rate and store every candidate, one batch at a time. Stops after 5 failed batches in a row. */
export async function runFullJevAnalysis(candidates: FeatureTrack[]): Promise<void> {
  if (g.__vynlJevFeatureJob?.status === "running") return;
  g.__vynlJevFeatureCancel = false;
  const job: FullRunJob = {
    status: "running",
    total: candidates.length,
    processed: 0,
    written: 0,
    unknown: 0,
    failedBatches: 0,
    lastFailure: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  g.__vynlJevFeatureJob = job;
  let failedInRow = 0;
  try {
    // ponytail: one request at a time (~1,500 for 15k tracks); raise concurrency once the account's rate limit is known
    for (let i = 0; i < candidates.length; i += FEATURE_BATCH_SIZE) {
      if (g.__vynlJevFeatureCancel) {
        job.status = "cancelled";
        break;
      }
      const batch = candidates.slice(i, i + FEATURE_BATCH_SIZE);
      const { features, failures } = await rateTracks(batch);
      job.processed += batch.length;
      if (failures.length) {
        job.failedBatches++;
        failedInRow++;
        job.lastFailure = `${failures[0].reason}${failures[0].status ? ` ${failures[0].status}` : ""}`;
        if (failedInRow >= 5) {
          job.status = "error";
          break;
        }
        // 429 / 529: back off before the next batch
        await new Promise((r) => setTimeout(r, 2000 * failedInRow));
        continue;
      }
      failedInRow = 0;
      job.written += storeFeatures(features);
      job.unknown += features.filter((f) => f.genreRefined == null && f.mood == null && f.energy == null).length;
    }
    if (job.status === "running") job.status = "complete";
  } catch (err) {
    job.status = "error";
    job.lastFailure = (err as Error).message;
  } finally {
    job.finishedAt = new Date().toISOString();
  }
}
