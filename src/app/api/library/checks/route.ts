/**
 * GET /api/library/checks?check=covers  albums without usable cover art
 * GET /api/library/checks?check=splits  albums split into several album groups,
 *                                        each candidate judged by Jev when it is on
 *
 * Read-only (VYNL-22). Fixes run through the existing housekeeping actions:
 * fetch-artwork (job, with album + albumArtist) and merge-split-album (with parts).
 */
import { NextRequest, NextResponse } from "next/server";
import * as fs from "fs";
import * as path from "path";
import { db } from "@/lib/db";
import { askJev, jevStatus } from "@/lib/jev";
import {
  albumsMissingCover,
  findSplitCandidates,
  splitQuestions,
  readSplitVerdict,
  LIKELY_SPLIT,
  type AlbumCoverRow,
  type AlbumGroupRow,
  type SplitCandidate,
  type SplitVerdict,
} from "@/lib/library-checks";

const sqlite = () => (db as any).session?.client || (db as any).$client;

// The covers route reads VYNL_COVERS_DIR, the artwork jobs write to public/covers; accept either.
const COVER_DIRS = [...new Set([process.env.VYNL_COVERS_DIR, path.join(process.cwd(), "public", "covers")].filter(Boolean) as string[])];

function coversCheck() {
  const rows = sqlite()
    .prepare(
      `SELECT album, COALESCE(album_artist, artist) AS album_artist, cover_path, COUNT(*) AS n
       FROM tracks WHERE source = 'local'
       GROUP BY album, COALESCE(album_artist, artist), cover_path`
    )
    .all() as { album: string; album_artist: string; cover_path: string | null; n: number }[];
  const groups = new Map<string, AlbumCoverRow>();
  for (const r of rows) {
    const key = `${r.album_artist}\u0000${r.album}`;
    const g = groups.get(key) ?? groups.set(key, { album: r.album, albumArtist: r.album_artist, trackCount: 0, coverPaths: [] }).get(key)!;
    g.trackCount += r.n;
    g.coverPaths.push(r.cover_path);
  }
  const missing = albumsMissingCover([...groups.values()], (file) => COVER_DIRS.some((d) => fs.existsSync(path.join(d, file))));
  return { albums: missing.map(({ album, albumArtist, trackCount }) => ({ album, albumArtist, trackCount })), totalAlbums: groups.size };
}

function loadGroups(): AlbumGroupRow[] {
  const rows = sqlite()
    .prepare(
      `SELECT album, COALESCE(album_artist, artist) AS album_artist, COUNT(*) AS n,
              GROUP_CONCAT(DISTINCT disc_number) AS discs, MAX(is_compilation) AS comp, MIN(year) AS year
       FROM tracks WHERE source = 'local' AND album != ''
       GROUP BY album, COALESCE(album_artist, artist)`
    )
    .all() as { album: string; album_artist: string; n: number; discs: string | null; comp: number | null; year: number | null }[];
  return rows.map((r) => ({
    album: r.album,
    albumArtist: r.album_artist,
    trackCount: r.n,
    discs: (r.discs || "").split(",").map((d) => parseInt(d, 10)).filter((d) => d > 0).sort((a, b) => a - b),
    isCompilation: r.comp === 1,
    year: r.year,
    sampleTitles: [],
  }));
}

// ponytail: Jev is asked for at most 40 candidates per check, 4 at a time
const JEV_MAX = 40;
const JEV_PARALLEL = 4;

async function splitsCheck() {
  const candidates = findSplitCandidates(loadGroups());
  const titles = sqlite().prepare(
    `SELECT title FROM tracks WHERE source = 'local' AND album = ? AND COALESCE(album_artist, artist) = ?
     ORDER BY disc_number, track_number LIMIT 6`
  );
  for (const c of candidates) {
    for (const p of c.parts) p.sampleTitles = (titles.all(p.album, p.albumArtist) as { title: string }[]).map((t) => t.title);
  }

  const verdicts = new Map<string, SplitVerdict>();
  let jevNote: string | null = null;
  if (jevStatus().active && candidates.length > 0) {
    const asked = candidates.slice(0, JEV_MAX);
    const failures = new Map<string, number>();
    for (let i = 0; i < asked.length; i += JEV_PARALLEL) {
      await Promise.all(
        asked.slice(i, i + JEV_PARALLEL).map(async (c: SplitCandidate) => {
          const { state, questions } = splitQuestions(c);
          const shape = c.parts.map((p) => `${p.trackCount}:${p.discs.join(".")}`).join("|");
          const res = await askJev(state, questions, { cacheKey: `split-check:${c.id}:${shape}`, timeoutMs: 15000 });
          if (!res.ok) {
            failures.set(res.reason, (failures.get(res.reason) ?? 0) + 1);
            return;
          }
          const v = readSplitVerdict(res.answers, c);
          if (v) verdicts.set(c.id, v);
        })
      );
      // Jev down or slow: don't hold the request for every remaining group.
      if (failures.size > 0) break;
    }
    const notes: string[] = [];
    if (failures.size > 0) notes.push(`Jev failed for ${[...failures.values()].reduce((a, b) => a + b, 0)} group(s) (${[...failures.keys()].join(", ")})`);
    if (candidates.length > JEV_MAX) notes.push(`Jev checked the first ${JEV_MAX} of ${candidates.length}`);
    jevNote = notes.join("; ") || null;
  }

  const out = candidates.map((c) => ({ ...c, jev: verdicts.get(c.id) ?? null }));
  // Jev's likely splits first, then the unchecked ones, then the ones Jev doubts.
  const rank = (x: (typeof out)[number]) => (x.jev ? (x.jev.probability >= LIKELY_SPLIT ? 2 + x.jev.probability : x.jev.probability) : 1.5);
  out.sort((a, b) => rank(b) - rank(a));
  return { candidates: out, jev: { active: jevStatus().active, note: jevNote } };
}

export async function GET(request: NextRequest) {
  const check = request.nextUrl.searchParams.get("check");
  try {
    if (check === "covers") return NextResponse.json(coversCheck());
    if (check === "splits") return NextResponse.json(await splitsCheck());
    return NextResponse.json({ error: "check must be covers or splits" }, { status: 400 });
  } catch (err) {
    console.error("Library check failed:", err);
    return NextResponse.json({ error: "Library check failed", details: String(err) }, { status: 500 });
  }
}
