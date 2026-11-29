import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { tracks, trackAudioFeatures } from "@/lib/db/schema";
import { eq, sql, or } from "drizzle-orm";
import * as sonos from "@/lib/sonos";
import { searchExternal } from "@/lib/acquisition";
import { streamPath, type ExternalSource, type ExternalTrack } from "@/lib/external-source";
import { matchedFields } from "@/lib/search-match";
import { askJev, jevStatus } from "@/lib/jev";
import { splitGenres, genreQuestions, pickGenres } from "@/lib/genre-map";
import { flagQuestions, pickFlags, type WebFlag } from "@/lib/web-flags";
import { createHash } from "crypto";

interface SearchResult {
  source: "local" | "spotify" | "youtube" | "soundcloud" | "radio";
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  coverPath?: string;
  trackId?: number;
  filePath?: string;
  spotifyUri?: string;
  youtubeId?: string;
  streamUrl?: string;
  externalId?: string;
  thumbnail?: string;
  matchedOn?: string[];
  /** VYNL-15: Jev's live/cover/karaoke/sped_up/remix flags; web results only, absent without Jev. */
  flags?: WebFlag[];
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q") || "";
  const sources = (request.nextUrl.searchParams.get("sources") || "local,spotify,radio").split(",");

  if (!query) {
    return NextResponse.json({ results: [] });
  }

  const results: SearchResult[] = [];

  // Start yt-dlp searches first so they run while the library, Jev, Spotify and radio are queried
  const webSources = (["youtube", "soundcloud"] as ExternalSource[]).filter((src) => sources.includes(src));
  const webSearches = Promise.allSettled(webSources.map((src) => searchExternal(src, query, 12, request.signal)));
  // VYNL-15: Jev flags start as soon as the web results are in, alongside the library, Spotify and radio work
  const webFlags = webSearches.then((settled) =>
    flagWebResults(query, settled.flatMap((o) => (o.status === "fulfilled" ? o.value : [])))
  );

  // Jev: map a genre or mood query ("Film-Music") to the library's real genres
  let mappedGenres: string[] = [];
  let jevNote: string | null = null;
  if (sources.includes("local")) {
    const mapped = await mapQueryToGenres(query);
    mappedGenres = mapped.genres;
    jevNote = mapped.note;
  }

  // Local library search
  if (sources.includes("local")) {
    // Escape LIKE wildcards so "100%" or "_" match literally.
    const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;
    const pattern = like(query);
    const rows = db
      .select({ track: tracks, genreRefined: trackAudioFeatures.genreRefined, styleTags: trackAudioFeatures.styleTags })
      .from(tracks)
      .leftJoin(trackAudioFeatures, eq(trackAudioFeatures.trackId, tracks.id))
      .where(
        or(
          sql`${tracks.title} LIKE ${pattern} ESCAPE '\\'`,
          sql`${tracks.artist} LIKE ${pattern} ESCAPE '\\'`,
          sql`${tracks.album} LIKE ${pattern} ESCAPE '\\'`,
          sql`${tracks.genre} LIKE ${pattern} ESCAPE '\\'`,
          sql`${trackAudioFeatures.genreRefined} LIKE ${pattern} ESCAPE '\\'`,
          sql`${trackAudioFeatures.styleTags} LIKE ${pattern} ESCAPE '\\'`,
          ...mappedGenres.map((g) => sql`${tracks.genre} LIKE ${like(g)} ESCAPE '\\'`)
        )
      )
      .limit(50)
      .all();

    const seen = new Set<number>();
    for (const { track: t, genreRefined, styleTags } of rows) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      results.push({
        source: "local",
        title: t.title,
        artist: t.artist,
        album: t.album,
        duration: t.duration,
        coverPath: t.coverPath || undefined,
        trackId: t.id,
        filePath: t.filePath,
        matchedOn: [
          ...matchedFields({ ...t, genreRefined, styleTags }, query),
          ...mappedGenres
            .filter((g) => t.genre?.toLowerCase().includes(g.toLowerCase()))
            .map((g) => `genre: ${g} (Jev)`),
        ],
      });
    }
  }

  // Spotify search
  if (sources.includes("spotify")) {
    try {
      const spotifyResults = await sonos.searchSpotify(query, 10);
      for (const item of spotifyResults) {
        results.push({
          source: "spotify",
          title: item.title || "Unknown",
          artist: item.artist || "Unknown",
          album: item.album || undefined,
          spotifyUri: item.uri,
        });
      }
    } catch {
      // Spotify search failed, continue
    }
  }

  // Radio Browser API search
  if (sources.includes("radio")) {
    try {
      const radioResponse = await fetch(
        `https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent(query)}?limit=10`,
        { headers: { "User-Agent": "Vynl/1.0" }, signal: AbortSignal.timeout(8000) }
      );
      if (radioResponse.ok) {
        const stations = await radioResponse.json();
        results.push(
          ...stations.map((s: { name: string; tags: string; url_resolved: string; favicon: string }) => ({
            source: "radio" as const,
            title: s.name,
            artist: s.tags || "Internet Radio",
            streamUrl: s.url_resolved,
            coverPath: s.favicon || undefined,
          }))
        );
      }
    } catch {
      // Radio search failed, continue
    }
  }

  // YouTube / SoundCloud results; one failing source must not fail the response
  const settled = await webSearches;
  const flagsById = await webFlags;
  settled.forEach((outcome, i) => {
    if (outcome.status !== "fulfilled") return;
    const src = webSources[i];
    for (const t of outcome.value) {
      const flags = flagsById.get(`${src}:${t.id}`);
      results.push({
        source: src,
        title: t.title,
        artist: t.artist ?? "Unknown",
        duration: t.duration ?? undefined,
        thumbnail: t.thumbnail ?? undefined,
        externalId: t.id,
        streamUrl: streamPath(src, t.id),
        ...(flags?.length ? { flags } : {}),
      });
    }
  });

  return NextResponse.json({ results, mappedGenres, jev: jevNote });
}

/**
 * Ask Jev which library genres a genre/mood query means. One request per
 * query, cached. Returns no genres (plain text matching only) when Jev is off,
 * has no key, fails, or reads the query as an artist, title or album.
 */
async function mapQueryToGenres(query: string): Promise<{ genres: string[]; note: string | null }> {
  if (!jevStatus().active) return { genres: [], note: null };
  const rows = db
    .selectDistinct({ genre: tracks.genre, artist: tracks.artist })
    .from(tracks)
    .where(sql`${tracks.genre} IS NOT NULL AND ${tracks.genre} != ''`)
    .all();
  const genres = splitGenres(rows);
  // ponytail: one question per genre; a library past ~300 genres needs a pre-filter (e.g. by play count)
  if (genres.length === 0 || genres.length > 300) return { genres: [], note: null };

  const norm = query.trim().toLowerCase();
  const genreKey = createHash("sha1").update(genres.map((g) => g.name).join("\n")).digest("hex").slice(0, 12);
  const { state, questions } = genreQuestions(query.trim(), genres);
  const res = await askJev(state, questions, { cacheKey: `genre-map:${genreKey}:${norm}` });
  if (!res.ok) return { genres: [], note: `Jev unavailable (${res.reason}); plain text matching only` };
  const picked = pickGenres(res.answers, genres);
  return { genres: picked.genres, note: picked.kind ? `Jev read the query as: ${picked.kind.replace(/_/g, " ")}` : null };
}

/**
 * VYNL-15: one Jev request flags every web result as live, cover, karaoke,
 * sped up or remix. Short timeout; on any failure the results carry no flags.
 */
async function flagWebResults(query: string, items: ExternalTrack[]): Promise<Map<string, WebFlag[]>> {
  const out = new Map<string, WebFlag[]>();
  try {
    if (items.length === 0 || !jevStatus().active) return out;
    const ids = items.map((t) => `${t.source}:${t.id}`);
    const idKey = createHash("sha1").update(ids.join("\n")).digest("hex").slice(0, 12);
    const { state, questions } = flagQuestions(items.map((t) => ({ title: t.title, channel: t.artist, duration: t.duration })));
    const res = await askJev(state, questions, { cacheKey: `web-flags:${query.trim().toLowerCase()}:${idKey}`, timeoutMs: 1500 });
    if (!res.ok) return out;
    pickFlags(res.answers, items.length).forEach((flags, i) => out.set(ids[i], flags));
  } catch {
    // Flags are only a hint; never fail the search over them.
  }
  return out;
}
