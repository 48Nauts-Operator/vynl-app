// [VynlDJ] — extractable: LLM-based track audio feature analysis
// Estimates BPM, energy, danceability, key, and refined genre from song metadata
// using Claude's knowledge of popular music. Designed for batch enrichment of entire libraries.

import { generateText, getActiveSettings } from "@/lib/llm";
import { db } from "@/lib/db";
import { tracks, trackAudioFeatures } from "@/lib/db/schema";
import { inArray, notInArray, sql } from "drizzle-orm";
import { MOODS, type Mood } from "@/lib/jev-vocab";
import { setSetting } from "@/lib/app-settings";

// [VynlDJ] — extractable: Camelot wheel mapping for harmonic mixing
const KEY_TO_CAMELOT: Record<string, string> = {
  "Ab major": "4B", "G# major": "4B",
  "Eb major": "5B", "D# major": "5B",
  "Bb major": "6B", "A# major": "6B",
  "F major": "7B",
  "C major": "8B",
  "G major": "9B",
  "D major": "10B",
  "A major": "11B",
  "E major": "12B",
  "B major": "1B", "Cb major": "1B",
  "F# major": "2B", "Gb major": "2B",
  "Db major": "3B", "C# major": "3B",
  "F minor": "4A",
  "C minor": "5A",
  "G minor": "6A",
  "D minor": "7A",
  "A minor": "8A",
  "E minor": "9A",
  "B minor": "10A",
  "F# minor": "11A", "Gb minor": "11A",
  "Db minor": "12A", "C# minor": "12A",
  "Ab minor": "1A", "G# minor": "1A",
  "Eb minor": "2A", "D# minor": "2A",
  "Bb minor": "3A", "A# minor": "3A",
};

export interface TrackInput {
  id: number;
  title: string;
  artist: string;
  album: string;
  genre: string | null;
  year: number | null;
}

export interface AnalysisResult {
  id: number;
  bpm: number | null;
  energy: number | null;
  danceability: number | null;
  key: string | null;
  camelot: string | null;
  genreRefined: string | null;
  styleTags: string[];
  mood: Mood | null;
  confidence: number;
}

/** "nightly": songs without a row. "weekly": also redo LLM rows written by another model. */
export type AnalysisKind = "manual" | "nightly" | "weekly";

/** Saved in app settings (`analysis_last_run`) so Settings shows it after a restart. */
export interface AnalysisRun {
  kind: AnalysisKind;
  model: string;
  startedAt: string;
  finishedAt: string;
  status: "complete" | "cancelled" | "error";
  total: number;
  enriched: number;
  errors: number;
  error?: string;
}

interface AnalysisJob {
  status: "running" | "complete" | "cancelled" | "error";
  phase: string;
  processed: number;
  total: number;
  enriched: number;
  errors: number;
  error?: string;
  startedAt: number;
  kind: AnalysisKind;
}

// globalThis pattern to persist across HMR
const _g = globalThis as typeof globalThis & {
  __vynl_trackAnalysis?: AnalysisJob | null;
  __vynl_trackAnalysisCancel?: boolean;
};

export function getAnalysisJob(): AnalysisJob | null {
  return _g.__vynl_trackAnalysis ?? null;
}

export function cancelAnalysisJob(): void {
  _g.__vynl_trackAnalysisCancel = true;
}

// [VynlDJ] — extractable: batch analysis via LLM
async function analyzeTrackBatch(batch: TrackInput[]): Promise<AnalysisResult[]> {
  const lines = batch.map((t) => {
    const genre = t.genre || "Unknown";
    const year = t.year || "?";
    return `${t.id}|${t.title}|${t.artist}|${t.album}|${genre}|${year}`;
  });

  const input = `id|title|artist|album|genre|year\n${lines.join("\n")}`;

  const text = await generateText({
    maxTokens: 4096,
    jsonMode: true,
    thinking: false,
    messages: [
      {
        role: "system",
        content: `You are a music analysis expert. For each track provided, estimate audio features based on your knowledge of the song, artist, and genre.

Return a JSON array where each element has:
- "id": the track ID from input (integer)
- "bpm": beats per minute (integer). Use genre conventions if you don't know the exact track.
  Rock/Pop: 100-140, Disco: 115-125, Hip-Hop: 85-105, Soul/R&B: 90-115, Jazz: 80-160, Electronic: 120-140
- "energy": 0.0-1.0 (0=ambient/calm, 0.5=moderate/groovy, 1.0=intense/anthemic)
- "danceability": 0.0-1.0 (0=not danceable, 1.0=peak dancefloor)
- "key": musical key (e.g., "C major", "A minor"). Estimate from knowledge or "unknown".
- "genre_refined": more specific genre (e.g., "Philly Soul" not just "Soul", "Synth-Pop" not just "Pop")
- "style_tags": 2-4 descriptive tags like ["groovy","upbeat","singalong","crowd-pleaser"]
- "mood": exactly one of ${MOODS.map((m) => `"${m}"`).join(", ")}
- "confidence": 0.0-1.0 (0.9+ for well-known hits, 0.3-0.5 for obscure tracks)

Rules:
- Return ONLY the JSON array, no explanation or markdown fences
- Compact JSON on as few lines as possible, no indentation
- Every track in the input MUST appear in the output
- Use null for fields you truly cannot estimate`,
      },
      {
        role: "user",
        content: `Analyze these ${batch.length} tracks. For each, provide your best estimate based on your knowledge of the artist, song, genre, and era.\n\n${input}\n\nRespond with ONLY a JSON array, no markdown fences.`,
      },
    ],
  });

  // Parse JSON (may be wrapped in fences despite instruction)
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (!jsonMatch) {
    throw new Error("Failed to parse analysis response");
  }

  const parsed = JSON.parse(jsonMatch[0]) as Array<{
    id: number;
    bpm: number | null;
    energy: number | null;
    danceability: number | null;
    key: string | null;
    genre_refined: string | null;
    style_tags: string[];
    mood?: string | null;
    confidence: number;
  }>;

  return parsed.map((r) => {
    const keyStr = r.key && r.key !== "unknown" ? r.key : null;
    const camelot = keyStr ? KEY_TO_CAMELOT[keyStr] ?? null : null;
    return {
      id: r.id,
      bpm: r.bpm,
      energy: r.energy != null ? Math.max(0, Math.min(1, r.energy)) : null,
      danceability: r.danceability != null ? Math.max(0, Math.min(1, r.danceability)) : null,
      key: keyStr,
      camelot,
      genreRefined: r.genre_refined ?? null,
      styleTags: r.style_tags ?? [],
      mood: MOODS.find((m) => m.toLowerCase() === String(r.mood ?? "").trim().toLowerCase()) ?? null,
      confidence: r.confidence ?? 0.5,
    };
  });
}

// Stop a run after this many failed batches in a row (wrong key, server down) instead of
// sending every remaining batch to a provider that keeps refusing.
const MAX_FAILED_BATCHES = 3;

// [VynlDJ] — extractable: full library analysis orchestrator
export async function runFullAnalysis(kind: AnalysisKind = "manual"): Promise<void> {
  // Prevent concurrent runs
  if (_g.__vynl_trackAnalysis?.status === "running") {
    return;
  }

  _g.__vynl_trackAnalysisCancel = false;
  const model = getActiveSettings().model;

  // Find tracks that don't yet have audio features. Jev rows (VYNL-13) never carry BPM
  // or key, so tracks with only a Jev row still get the LLM's BPM, key and camelot.
  const existingIds = db
    .select({ trackId: trackAudioFeatures.trackId })
    .from(trackAudioFeatures)
    .where(sql`${trackAudioFeatures.analysisMethod} != 'jev' OR ${trackAudioFeatures.bpm} IS NOT NULL`)
    .all()
    .map((r) => r.trackId);
  const jevOnly = new Set(
    db.select({ trackId: trackAudioFeatures.trackId }).from(trackAudioFeatures)
      .where(sql`${trackAudioFeatures.analysisMethod} = 'jev' AND ${trackAudioFeatures.bpm} IS NULL`)
      .all().map((r) => r.trackId)
  );
  // Weekly: LLM rows from another (or an unrecorded) model are analysed again.
  const staleIds =
    kind === "weekly"
      ? db.select({ trackId: trackAudioFeatures.trackId }).from(trackAudioFeatures)
          .where(sql`${trackAudioFeatures.analysisMethod} = 'llm' AND (${trackAudioFeatures.model} IS NULL OR ${trackAudioFeatures.model} != ${model})`)
          .all().map((r) => r.trackId)
      : [];

  const unanalyzed = [
    ...(existingIds.length > 0
      ? db.select().from(tracks).where(notInArray(tracks.id, existingIds)).all()
      : db.select().from(tracks).all()),
    ...(staleIds.length > 0 ? db.select().from(tracks).where(inArray(tracks.id, staleIds)).all() : []),
  ];

  const total = unanalyzed.length;
  const job: AnalysisJob = {
    status: "running",
    phase: "analyzing",
    processed: 0,
    total,
    enriched: 0,
    errors: 0,
    startedAt: Date.now(),
    kind,
  };
  _g.__vynl_trackAnalysis = job;

  const BATCH_SIZE = 20;
  let failedInRow = 0;

  for (let i = 0; i < unanalyzed.length; i += BATCH_SIZE) {
    if (_g.__vynl_trackAnalysisCancel) {
      job.status = "cancelled";
      break;
    }

    const batch: TrackInput[] = unanalyzed.slice(i, i + BATCH_SIZE).map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      genre: t.genre,
      year: t.year,
    }));

    try {
      const results = await analyzeTrackBatch(batch);
      failedInRow = 0;

      // Insert results into DB
      const validIds = new Set(batch.map((b) => b.id));
      for (const r of results) {
        if (!validIds.has(r.id)) continue;
        try {
          if (jevOnly.has(r.id)) {
            // Keep Jev's energy, genre, mood and tags; add only what Jev leaves out.
            db.update(trackAudioFeatures)
              .set({ bpm: r.bpm, key: r.key, camelot: r.camelot })
              .where(sql`${trackAudioFeatures.trackId} = ${r.id} AND ${trackAudioFeatures.analysisMethod} = 'jev'`)
              .run();
            job.enriched++;
            continue;
          }
          const values = {
            bpm: r.bpm,
            energy: r.energy,
            danceability: r.danceability,
            key: r.key,
            camelot: r.camelot,
            genreRefined: r.genreRefined,
            styleTags: JSON.stringify(r.styleTags),
            mood: r.mood,
            analysisMethod: "llm",
            confidence: r.confidence,
            model,
          };
          // Upsert only over 'llm' rows (weekly refresh); a Jev or manual row is never overwritten.
          db.insert(trackAudioFeatures)
            .values({ trackId: r.id, ...values })
            .onConflictDoUpdate({
              target: trackAudioFeatures.trackId,
              set: { ...values, analyzedAt: sql`datetime('now')` },
              setWhere: sql`${trackAudioFeatures.analysisMethod} = 'llm'`,
            })
            .run();
          job.enriched++;
        } catch {
          // Constraint error — skip
          job.errors++;
        }
      }

      job.processed += batch.length;
    } catch (err) {
      console.error("Batch analysis error:", err);
      job.errors += batch.length;
      job.processed += batch.length;
      job.error = err instanceof Error ? err.message : String(err);
      if (++failedInRow >= MAX_FAILED_BATCHES) {
        job.status = "error";
        job.error = `Stopped after ${MAX_FAILED_BATCHES} failed batches in a row: ${job.error}`;
        break;
      }
    }
  }

  if (job.status === "running") {
    // Every batch failed (e.g. server unreachable, two batches only): that is an error, not "complete".
    job.status = total > 0 && job.enriched === 0 && job.errors > 0 ? "error" : "complete";
  }
  job.phase = "done";
  const run: AnalysisRun = {
    kind,
    model,
    startedAt: new Date(job.startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    status: job.status as AnalysisRun["status"],
    total,
    enriched: job.enriched,
    errors: job.errors,
    ...(job.error ? { error: job.error.slice(0, 300) } : {}),
  };
  setSetting("analysis_last_run", JSON.stringify(run));
  console.log(`[analysis] ${kind} run ${run.status}: ${run.enriched}/${total} enriched, ${run.errors} errors${run.error ? ` (${run.error})` : ""}`);
}
