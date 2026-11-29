import { choice, type JevAnswer, type JevQuestion } from "./jev-core.ts";

/**
 * VYNL-15: clean "Artist - Song (Official Video)" uploads before import.
 * Code builds the candidate pieces; Jev only picks which piece is the artist
 * and which the title (or keeps the upload as it is). Pure: no db, no Next.
 */

/** Words that only describe the upload, never the song. A bracket made only of these is dropped. */
const NOISE_WORDS = new Set([
  "official", "music", "video", "videoclip", "audio", "only", "lyric", "lyrics", "with", "letra",
  "visualizer", "visualiser", "hd", "hq", "4k", "1080p", "720p", "mv", "m/v", "clip", "officiel", "full",
]);
// Unbracketed "... Official Music Video" at the end; needs "official" so "Home Video" survives.
const TRAILING_NOISE = /\s+official\s+(?:(?:music|lyric|hd|4k)\s+)*(?:video|audio|visuali[sz]er)$/i;
const SEPARATORS = /\s+[-–—~]\s+|\s*\|\s*|\s+\/\/\s+/;
const FEAT = /\s*[([]?\s*\b(?:ft|feat|featuring)\b\.?\s+[^)\]]+[)\]]?/i;
const MAX_CANDIDATES = 8;

/** Option name that keeps the upload's own title and channel. */
export const KEEP = "keep as is";

function squash(s: string): string {
  return s.replace(/\s+/g, " ").replace(/^[\s\-–—~|:,]+|[\s\-–—~|:,]+$/g, "").trim();
}

// Allowed next to noise words ("Official Video 2019 Remastered") but never noise alone ("(Remastered 2011)").
const SOFT_WORD = /^(?:\d{4}|remaster(?:ed)?)$/;

function isNoise(inner: string): boolean {
  const words = inner.toLowerCase().split(/[\s,&+]+|(?<!m)\/(?!v)/).filter(Boolean);
  const real = words.filter((w) => !SOFT_WORD.test(w));
  return real.length > 0 && real.every((w) => NOISE_WORDS.has(w));
}

/** Drop bracketed upload noise like "(Official Music Video)" or "[HD]"; keep "(Live at Wembley)". */
export function stripNoise(title: string): string {
  let s = title.replace(/[([{【]([^)\]}】]*)[)\]}】]/g, (m, inner: string) => (isNoise(inner) ? " " : m));
  s = s.replace(/#\S+/g, " ");
  for (let i = 0; i < 2; i++) s = squash(s).replace(TRAILING_NOISE, "");
  return squash(s);
}

/** "RickAstleyVEVO" -> "Rick Astley", "Rick Astley - Topic" -> "Rick Astley". */
export function cleanChannel(channel: string | null | undefined): string {
  let s = (channel ?? "").trim();
  if (/vevo$/i.test(s)) {
    s = s.replace(/\s*vevo$/i, "");
    if (!/\s/.test(s)) s = s.replace(/([a-z])([A-Z])/g, "$1 $2");
  }
  s = s.replace(/\s+-\s+topic$/i, "").replace(/\s+official(?:\s+channel)?$/i, "");
  return squash(s);
}

/**
 * Candidate pieces for the artist and the title, in title order, then the
 * cleaned channel. Splits on " - ", "|", "//", quotes and "ft./feat.".
 */
export function titleCandidates(title: string, channel?: string | null): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    const v = squash(s);
    if (v && v.length <= 200 && !out.some((o) => o.toLowerCase() === v.toLowerCase()) && v.toLowerCase() !== KEEP) out.push(v);
  };
  const clean = stripNoise(title.replace(/[“”„«»]/g, '"'));
  const segments = clean.split(SEPARATORS).map(squash).filter((p) => p && !isNoise(p));
  const pieces: string[] = [];
  for (const part of segments) {
    // Artist "Title" / Artist 'Title': the quoted part is its own piece.
    const q = part.match(/"([^"]+)"|(?:^|\s)'([^']+)'(?=\s|$|[,.!?)])/);
    if (q) {
      const quoted = q[1] ?? q[2];
      pieces.push(part.slice(0, q.index), quoted, part.slice((q.index ?? 0) + q[0].length));
    } else pieces.push(part);
  }
  const real = pieces.map(squash).filter((p) => p && !isNoise(p));
  for (const p of real) {
    add(p);
    const noFeat = p.replace(FEAT, "");
    if (noFeat !== p) add(noFeat);
  }
  // The whole cleaned title, for songs whose name itself has a " - " in it.
  if (segments.length > 1) add(segments.join(" - ").replace(/"/g, ""));
  add(cleanChannel(channel));
  return out.slice(0, MAX_CANDIDATES);
}

/** One request, two Choice questions over the same code-built candidates. */
export function cleanupQuestions(title: string, channel: string | null | undefined, candidates: string[]) {
  const state = { upload: { title, channel: channel ?? "" } };
  const options = (keepText: string): Record<string, string | null> => ({
    ...Object.fromEntries(candidates.map((c) => [c, null])),
    [KEEP]: keepText,
  });
  const questions: Record<string, JevQuestion> = {
    artist: choice(
      "`upload.title` is the title of a music upload on YouTube or SoundCloud, posted by the channel `upload.channel`. Which option is the name of the performing artist of the song, as it should be filed in a music library?",
      options("None of the other options is the artist")
    ),
    title: choice(
      "`upload.title` is the title of a music upload on YouTube or SoundCloud, posted by the channel `upload.channel`. Which option is the song title, without the artist's name and without upload words such as Official Video, as it should be filed in a music library?",
      options("None of the other options is the song title")
    ),
  };
  return { state, questions };
}

export interface CleanMetadata {
  title: string;
  artist: string;
  /** True when Jev changed at least one field. */
  changed: boolean;
}

function picked(a: JevAnswer | undefined, candidates: string[], threshold: number): string | null {
  if (a?.type !== "choice" || a.choice === KEEP || !candidates.includes(a.choice)) return null;
  return (a.probabilities[a.choice] ?? 0) >= threshold ? a.choice : null;
}

/**
 * Turn Jev's picks into artist/title. A field Jev keeps, or picks below the
 * threshold, stays as uploaded. Both fields on the same piece means Jev is
 * confused: keep everything.
 * ponytail: fixed 0.6 threshold; tune once real uploads have run through it
 */
export function decideCleanup(
  answers: Record<string, JevAnswer>,
  candidates: string[],
  original: { title: string; artist: string },
  threshold = 0.6
): CleanMetadata {
  const keep = { ...original, changed: false };
  const artist = picked(answers.artist, candidates, threshold);
  const title = picked(answers.title, candidates, threshold);
  if (artist && title && artist.toLowerCase() === title.toLowerCase()) return keep;
  const next = { title: title ?? original.title, artist: artist ?? original.artist };
  if (next.title.toLowerCase() === next.artist.toLowerCase()) return keep;
  return { ...next, changed: next.title !== original.title || next.artist !== original.artist };
}
