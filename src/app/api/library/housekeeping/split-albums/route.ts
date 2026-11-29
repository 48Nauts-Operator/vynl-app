import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { askJev, jevStatus } from "@/lib/jev";
import { splitArtistClusters, creditSplitQuestions, LIKELY_SPLIT } from "@/lib/library-checks";

interface SplitAlbumArtist {
  name: string;
  trackCount: number;
}

interface SplitAlbum {
  album: string;
  artists: SplitAlbumArtist[];
  totalTracks: number;
  suggestedPrimary: string;
  /** Jev's probability that the credits are one release; null when Jev is off or failed. */
  jev: number | null;
}

// ponytail: Jev is asked for at most 40 albums per load, 4 at a time (same as Library checks)
const JEV_MAX = 40;
const JEV_PARALLEL = 4;

export async function GET() {
  try {
    // Find albums with multiple distinct albumArtist/artist values
    const rows = db.all(sql`
      SELECT album,
             COALESCE(album_artist, artist) as effective_artist,
             COUNT(*) as track_count
      FROM tracks
      WHERE album != 'Unknown Album' AND album != ''
      GROUP BY album, effective_artist
    `) as { album: string; effective_artist: string; track_count: number }[];

    // Group by album name
    const albumMap = new Map<string, SplitAlbumArtist[]>();
    for (const row of rows) {
      if (!albumMap.has(row.album)) albumMap.set(row.album, []);
      albumMap.get(row.album)!.push({
        name: row.effective_artist,
        trackCount: row.track_count,
      });
    }

    // Filter to only albums with >1 distinct artist
    const splitAlbums: SplitAlbum[] = [];
    for (const [album, all] of albumMap) {
      // Exclude true compilations: "Various Artists" present or >10 distinct artists
      const isCompilation =
        all.some((a) => a.name.toLowerCase() === "various artists") ||
        all.length > 10;
      if (isCompilation) continue;

      // Same title by unrelated artists is two albums; only credits sharing a main artist are a split.
      for (const artists of splitArtistClusters(all)) {

      // Sort by track count descending — most tracks = likely primary artist
      artists.sort((a, b) => b.trackCount - a.trackCount);
      const totalTracks = artists.reduce((sum, a) => sum + a.trackCount, 0);

      splitAlbums.push({
        album,
        artists,
        totalTracks,
        suggestedPrimary: artists[0].name,
        jev: null,
      });
      }
    }

    // Sort by total tracks descending (biggest problems first)
    splitAlbums.sort((a, b) => b.totalTracks - a.totalTracks);

    let jevNote: string | null = null;
    if (jevStatus().active && splitAlbums.length > 0) {
      const titles = (album: string, artist: string) =>
        (db.all(sql`SELECT title FROM tracks WHERE album = ${album} AND COALESCE(album_artist, artist) = ${artist}
                    ORDER BY disc_number, track_number LIMIT 6`) as { title: string }[]).map((t) => t.title);
      const asked = splitAlbums.slice(0, JEV_MAX);
      let failed = 0;
      for (let i = 0; i < asked.length && failed === 0; i += JEV_PARALLEL) {
        await Promise.all(
          asked.slice(i, i + JEV_PARALLEL).map(async (sa) => {
            const credits = sa.artists.map((a) => ({ ...a, sampleTitles: titles(sa.album, a.name) }));
            const { state, questions } = creditSplitQuestions(sa.album, credits);
            const shape = sa.artists.map((a) => `${a.name}:${a.trackCount}`).join("|");
            const res = await askJev(state, questions, { cacheKey: `credit-split:${sa.album}:${shape}`, timeoutMs: 15000 });
            const same = res.ok ? res.answers.same : undefined;
            if (same?.type === "noul") sa.jev = same.noul;
            else failed++;
          })
        );
      }
      const notes: string[] = [];
      if (failed > 0) notes.push(`Jev failed for ${failed} album(s)`);
      if (splitAlbums.length > JEV_MAX) notes.push(`Jev checked the first ${JEV_MAX} of ${splitAlbums.length}`);
      jevNote = notes.join("; ") || null;
      // Jev's likely splits first, unchecked next, the ones Jev doubts last.
      const rank = (x: SplitAlbum) => (x.jev === null ? 1.5 : x.jev >= LIKELY_SPLIT ? 2 + x.jev : x.jev);
      splitAlbums.sort((a, b) => rank(b) - rank(a));
    }

    return NextResponse.json({ splitAlbums, jev: { active: jevStatus().active, note: jevNote } });
  } catch (err) {
    console.error("Split album detection error:", err);
    return NextResponse.json(
      { error: "Failed to detect split albums", details: String(err) },
      { status: 500 }
    );
  }
}
