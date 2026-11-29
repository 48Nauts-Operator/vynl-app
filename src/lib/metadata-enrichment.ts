// Metadata enrichment background job
// Phase 1: Re-read embedded metadata from audio files (fast, ~50ms/track)
// Phase 2: Query MusicBrainz API for remaining gaps (1 req/sec rate limit)

import { db } from "@/lib/db";
import { askJev, jevStatus } from "@/lib/jev";
import {
  buildMatchRequest,
  decideMatch,
  fallbackMatch,
  fillableFields,
  parseCandidates,
  planWrite,
  type MbCandidate,
  type MatchProposal,
} from "@/lib/mb-match";

export interface MetadataEnrichJob {
  status: "running" | "complete" | "cancelled" | "error";
  phase: "embedded" | "musicbrainz" | "complete";
  phaseDetail: string;
  totalTracks: number;
  processedTracks: number;
  embeddedFound: number;
  mbQueried: number;
  mbFound: number;
  gapsRemaining: number;
  errors: number;
  /** VYNL-17: MusicBrainz lookups where Jev chose the recording (or none). */
  jevDecided?: number;
  startedAt: string;
  error?: string;
}

// globalThis pattern to persist across HMR
const _g = globalThis as typeof globalThis & {
  __vynl_enrichJob?: MetadataEnrichJob | null;
  __vynl_enrichCancel?: boolean;
};

export function getEnrichmentStatus(): MetadataEnrichJob | null {
  return _g.__vynl_enrichJob ?? null;
}

export function cancelEnrichment(): void {
  _g.__vynl_enrichCancel = true;
}

interface GapTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  year: number | null;
  genre: string | null;
  duration: number | null;
  file_path: string;
  user_overridden_fields: string | null;
}

export async function startEnrichment(): Promise<void> {
  if (_g.__vynl_enrichJob?.status === "running") return;

  const sqlite = (db as any).session?.client || (db as any).$client;
  _g.__vynl_enrichCancel = false;

  // Find tracks missing year or genre. VYNL-17: a gap the user set in the
  // metadata editor (user_overridden_fields) is theirs, so it is not a gap.
  const gaps: GapTrack[] = (
    sqlite
      .prepare(
        `SELECT id, title, artist, album, year, genre, duration, file_path, user_overridden_fields
         FROM tracks
         WHERE source = 'local' AND (year IS NULL OR year = 0 OR genre IS NULL OR genre = '')
         ORDER BY album, track_number`
      )
      .all() as GapTrack[]
  ).filter((t) => {
    const can = fillableFields(t);
    return can.year || can.genre;
  });

  const job: MetadataEnrichJob = {
    status: "running",
    phase: "embedded",
    phaseDetail: "Reading embedded metadata from audio files...",
    totalTracks: gaps.length,
    processedTracks: 0,
    embeddedFound: 0,
    mbQueried: 0,
    mbFound: 0,
    gapsRemaining: gaps.length,
    errors: 0,
    startedAt: new Date().toISOString(),
  };
  _g.__vynl_enrichJob = job;

  if (gaps.length === 0) {
    job.status = "complete";
    job.phase = "complete";
    job.phaseDetail = "No tracks need enrichment";
    return;
  }

  // Run async without blocking
  runEnrichment(gaps, job, sqlite).catch((err) => {
    job.status = "error";
    job.error = String(err);
  });
}

async function runEnrichment(
  gaps: GapTrack[],
  job: MetadataEnrichJob,
  sqlite: any
): Promise<void> {
  // ── Phase 1: Embedded metadata ──
  const { parseFile } = await import("music-metadata");
  const updateStmt = sqlite.prepare(
    `UPDATE tracks SET year = COALESCE(?, year), genre = COALESCE(?, genre) WHERE id = ?`
  );
  const rowStmt = sqlite.prepare(
    `SELECT year, genre, user_overridden_fields FROM tracks WHERE id = ?`
  );
  // VYNL-17: re-read the row right before writing so an edit made while the
  // job runs (it can take hours) is never overwritten; only fillable gaps
  // that are not in user_overridden_fields get a value.
  const writeGaps = (id: number, proposed: { year: number | null; genre: string | null }) => {
    const row = rowStmt.get(id);
    if (!row) return { year: null, genre: null };
    const w = planWrite(row, proposed);
    if (w.year || w.genre) updateStmt.run(w.year, w.genre, id);
    return w;
  };

  const remainingAfterEmbedded: GapTrack[] = [];

  for (const track of gaps) {
    if (_g.__vynl_enrichCancel) {
      job.status = "cancelled";
      job.phaseDetail = "Cancelled by user";
      return;
    }

    try {
      const meta = await parseFile(track.file_path, { skipCovers: true });
      const embeddedYear = meta.common.year ?? null;
      const embeddedGenre = meta.common.genre?.[0] ?? null;

      const can = fillableFields(track);
      const needsYear = can.year;
      const needsGenre = can.genre;
      const { year: newYear, genre: newGenre } = writeGaps(track.id, {
        year: embeddedYear,
        genre: embeddedGenre,
      });

      if (newYear || newGenre) {
        job.embeddedFound++;
      }

      // Check if still has gaps after update
      const stillMissingYear = needsYear && !newYear;
      const stillMissingGenre = needsGenre && !newGenre;
      if (stillMissingYear || stillMissingGenre) {
        remainingAfterEmbedded.push({
          ...track,
          year: newYear ?? track.year,
          genre: newGenre ?? track.genre,
        });
      }
    } catch {
      // File not accessible or unreadable — still a gap
      remainingAfterEmbedded.push(track);
      job.errors++;
    }

    job.processedTracks++;
    job.phaseDetail = `Phase 1: ${job.processedTracks}/${gaps.length} files checked, ${job.embeddedFound} found`;
  }

  // ── Phase 2: MusicBrainz API ──
  if (_g.__vynl_enrichCancel) {
    job.status = "cancelled";
    job.phaseDetail = "Cancelled by user";
    return;
  }

  if (remainingAfterEmbedded.length === 0) {
    job.status = "complete";
    job.phase = "complete";
    job.gapsRemaining = 0;
    job.phaseDetail = `Done! ${job.embeddedFound} from files, no MusicBrainz needed`;
    return;
  }

  job.phase = "musicbrainz";
  job.phaseDetail = `Phase 2: Querying MusicBrainz for ${remainingAfterEmbedded.length} remaining tracks...`;

  for (const track of remainingAfterEmbedded) {
    if (_g.__vynl_enrichCancel) {
      job.status = "cancelled";
      job.phaseDetail = "Cancelled by user";
      return;
    }

    try {
      const candidates = await queryMusicBrainz(track.title, track.artist);
      job.mbQueried++;

      const result = await pickRecording(track, candidates);
      if (result.reason.startsWith("jev")) job.jevDecided = (job.jevDecided ?? 0) + 1;
      if (result.index !== null) {
        const { year: newYear, genre: newGenre } = writeGaps(track.id, result);
        if (newYear || newGenre) {
          job.mbFound++;
        }
      }
    } catch {
      job.errors++;
    }

    job.phaseDetail = `Phase 2: ${job.mbQueried}/${remainingAfterEmbedded.length} MusicBrainz queries, ${job.mbFound} found${job.jevDecided ? ` (Jev decided ${job.jevDecided})` : ""}`;

    // Rate limit: 1 request per second
    await new Promise((r) => setTimeout(r, 1100));
  }

  // Final gap count
  const finalGaps: { cnt: number } = sqlite
    .prepare(
      `SELECT COUNT(*) as cnt FROM tracks
       WHERE source = 'local' AND (year IS NULL OR year = 0 OR genre IS NULL OR genre = '')`
    )
    .get();

  job.gapsRemaining = finalGaps.cnt;
  job.status = "complete";
  job.phase = "complete";
  job.phaseDetail = `Done! ${job.embeddedFound} from files, ${job.mbFound} from MusicBrainz, ${job.gapsRemaining} still missing`;
}

/** VYNL-17: up to 5 candidate recordings (as identify.ts does), not just the first. */
async function queryMusicBrainz(
  title: string,
  artist: string
): Promise<MbCandidate[]> {
  const query = encodeURIComponent(
    `recording:"${title}" AND artist:"${artist}"`
  );
  const url = `https://musicbrainz.org/ws/2/recording?query=${query}&fmt=json&limit=5`;

  // MusicBrainz answers 503 when callers exceed ~1 request/s; back off and retry
  // instead of treating it as "no candidates".
  let res: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await fetch(url, {
      headers: {
        "User-Agent": "Vynl/1.0 (https://github.com/vynl-music)",
        Accept: "application/json",
      },
    });
    if (res.status !== 503) break;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }

  if (!res || !res.ok) return [];

  return parseCandidates(await res.json(), 5);
}

/**
 * VYNL-17: Jev picks the candidate that is this track (or none) and maps its
 * tags to a REFINED_GENRES entry. Without Jev, or when the call fails, the
 * pre-VYNL-17 behaviour: first candidate, its first listed release year,
 * its first tag (now skipping non-genre tags such as "seen live").
 */
async function pickRecording(track: GapTrack, candidates: MbCandidate[]): Promise<MatchProposal> {
  if (candidates.length === 0) return fallbackMatch(candidates, track.artist);
  if (!jevStatus().active) return fallbackMatch(candidates, track.artist);

  const { state, questions } = buildMatchRequest(
    { title: track.title, artist: track.artist, album: track.album, duration: track.duration, year: track.year },
    candidates,
    fillableFields(track).genre
  );
  const res = await askJev(state, questions, {
    cacheKey: `mb-match:${track.id}:${candidates.map((c) => c.id).join(",")}:${Object.keys(questions).length}`,
    timeoutMs: 10_000,
  });
  if (!res.ok) return fallbackMatch(candidates, track.artist);
  return decideMatch(res.answers, candidates);
}

/** Get current gap counts for the Settings UI badges */
export function getMetadataGaps(): {
  missingYear: number;
  missingGenre: number;
  totalTracks: number;
} {
  const sqlite = (db as any).session?.client || (db as any).$client;
  const row = sqlite
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN year IS NULL OR year = 0 THEN 1 ELSE 0 END) as missing_year,
         SUM(CASE WHEN genre IS NULL OR genre = '' THEN 1 ELSE 0 END) as missing_genre
       FROM tracks WHERE source = 'local'`
    )
    .get() as { total: number; missing_year: number; missing_genre: number };

  return {
    totalTracks: row.total,
    missingYear: row.missing_year,
    missingGenre: row.missing_genre,
  };
}
