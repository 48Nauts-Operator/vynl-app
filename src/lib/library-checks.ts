/**
 * VYNL-22 library checks. Pure: no DB, no Next, so node tests can load it.
 * - Albums without cover art (cover_path empty, or a local cover file is gone).
 * - Albums split into several album groups (Disc 1+2 in one, Disc 3 in another),
 *   found by code rules; Jev judges each candidate group, André confirms the merge.
 */
import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";

// ── Cover check ──

export interface AlbumCoverRow {
  album: string;
  albumArtist: string;
  trackCount: number;
  /** Distinct tracks.cover_path values of the album group ("" / null = none). */
  coverPaths: (string | null)[];
}

/** File name of a Vynl-served cover ("/api/covers/x.jpg", legacy "/covers/x.jpg"), else null. */
export function localCoverFile(coverPath: string): string | null {
  const m = /^\/(?:api\/)?covers\/([A-Za-z0-9._-]+)$/.exec(coverPath.trim());
  return m ? m[1] : null;
}

/**
 * Albums where no track has usable art: every cover_path is empty, or points
 * at a local cover file that `coverFileExists` says is gone. Remote URLs count
 * as present (we do not fetch them).
 */
export function albumsMissingCover(rows: AlbumCoverRow[], coverFileExists: (file: string) => boolean): AlbumCoverRow[] {
  return rows
    .filter((r) => {
      const usable = r.coverPaths.some((p) => {
        if (!p || !p.trim()) return false;
        const file = localCoverFile(p);
        return file ? coverFileExists(file) : true;
      });
      return !usable;
    })
    .sort((a, b) => a.albumArtist.localeCompare(b.albumArtist) || a.album.localeCompare(b.album));
}

// ── Split album groups ──

export interface AlbumGroupRow {
  album: string;
  /** COALESCE(album_artist, artist): how the Albums page groups tracks. */
  albumArtist: string;
  trackCount: number;
  /** Distinct disc numbers of the group's tracks (null / 0 dropped). */
  discs: number[];
  isCompilation: boolean;
  year: number | null;
  sampleTitles: string[];
}

export interface SplitCandidate {
  /** Stable id from the member groups, used as the Jev cache key and React key. */
  id: string;
  base: string;
  parts: AlbumGroupRow[];
  /** Which code rules fired: "disc-suffix" and/or "complementary-discs". */
  signals: string[];
  /** Names André (or Jev) can keep for the merged album; [0] is the code default. */
  nameOptions: string[];
  /** Album artist of the biggest part; the merge moves files under it. */
  suggestedArtist: string;
}

const DISC_SUFFIX =
  /[\s,:\-–]*[\[(]?\s*(?:disc|disk|cd)\s*\.?\s*(\d{1,2})(?:\s*(?:of|\/)\s*\d{1,2})?\s*[\])]?\s*$/i;

/** "Abbey Road [Disc 3]" → { title: "Abbey Road", disc: 3 }; no suffix → disc null. */
export function splitDiscSuffix(album: string): { title: string; disc: number | null } {
  const m = DISC_SUFFIX.exec(album);
  if (!m || m.index === 0) return { title: album.trim(), disc: null };
  return { title: album.slice(0, m.index).trim(), disc: parseInt(m[1], 10) };
}

/** Lowercase, no accents, "&" → "and", punctuation folded to single spaces. */
export function normalizeTitle(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Main artist of a credit: "The Beatles feat. X" → "beatles". */
export function primaryArtist(s: string): string {
  const head = s.split(/\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+|\s*[,;&]\s*/i)[0] ?? s;
  return normalizeTitle(head).replace(/^the /, "");
}

/**
 * Credits under one album title, grouped by main artist. Only groups with more
 * than one credit are splits ("Falco" + "Falco, Mixer"); "Coming Home" by
 * Lionel Richie and by Usher are two albums, not one.
 */
export function splitArtistClusters<T extends { name: string }>(artists: T[]): T[][] {
  const byMain = new Map<string, T[]>();
  for (const a of artists) {
    const k = primaryArtist(a.name);
    byMain.set(k, [...(byMain.get(k) ?? []), a]);
  }
  return [...byMain.values()].filter((g) => g.length > 1);
}

const isVarious = (a: string) => /^various( artists)?$/.test(normalizeTitle(a));

/** Same artist (main credit) or both compilations / Various Artists. */
export function artistsOverlap(a: AlbumGroupRow, b: AlbumGroupRow): boolean {
  const compA = a.isCompilation || isVarious(a.albumArtist);
  const compB = b.isCompilation || isVarious(b.albumArtist);
  if (compA && compB) return true;
  const pa = primaryArtist(a.albumArtist);
  return pa.length > 0 && pa === primaryArtist(b.albumArtist);
}

/** Disc numbers as a part sees them: the tag, or the "Disc 3" suffix when untagged. */
function partDiscs(p: AlbumGroupRow): number[] {
  if (p.discs.length > 0) return p.discs;
  const d = splitDiscSuffix(p.album).disc;
  return d ? [d] : [];
}

/** Every part has known discs and no disc number appears in two parts. */
export function discsComplement(parts: AlbumGroupRow[]): boolean {
  const seen = new Set<number>();
  for (const p of parts) {
    const discs = partDiscs(p);
    if (discs.length === 0) return false;
    for (const d of discs) {
      if (seen.has(d)) return false;
      seen.add(d);
    }
  }
  return true;
}

function candidateId(parts: AlbumGroupRow[]): string {
  const key = parts.map((p) => `${p.albumArtist}\u0000${p.album}`).sort().join("\u0001");
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Album groups that look like one release split in several: same title after
 * dropping a "Disc 3" / "CD2" suffix, the same main artist (or all
 * compilations), and either a disc suffix in a name or disc numbers that
 * complement each other. Same-name groups that share disc numbers are left out
 * (duplicates, not splits; Beets Doctor and Duplicates cover those).
 * ponytail: the same-name / different-credit case ("X" vs "X feat. Y", all disc 1) stays with the existing Split Albums tool in Settings
 */
export function findSplitCandidates(rows: AlbumGroupRow[]): SplitCandidate[] {
  const buckets = new Map<string, AlbumGroupRow[]>();
  for (const r of rows) {
    if (!r.album || r.album === "Unknown Album") continue;
    const base = normalizeTitle(splitDiscSuffix(r.album).title);
    if (!base) continue;
    (buckets.get(base) ?? buckets.set(base, []).get(base)!).push(r);
  }

  const out: SplitCandidate[] = [];
  for (const [base, groups] of buckets) {
    if (groups.length < 2) continue;
    // Connected components of "artists overlap", so two different
    // "Greatest Hits" by different artists never land in one candidate.
    const seen = new Set<number>();
    for (let i = 0; i < groups.length; i++) {
      if (seen.has(i)) continue;
      const comp: AlbumGroupRow[] = [];
      const stack = [i];
      seen.add(i);
      while (stack.length) {
        const k = stack.pop()!;
        comp.push(groups[k]);
        for (let j = 0; j < groups.length; j++) {
          if (!seen.has(j) && artistsOverlap(groups[k], groups[j])) {
            seen.add(j);
            stack.push(j);
          }
        }
      }
      if (comp.length < 2) continue;

      const signals: string[] = [];
      if (comp.some((p) => splitDiscSuffix(p.album).disc !== null)) signals.push("disc-suffix");
      if (discsComplement(comp)) signals.push("complementary-discs");
      if (signals.length === 0) continue;

      const parts = [...comp].sort((a, b) => (partDiscs(a)[0] ?? 99) - (partDiscs(b)[0] ?? 99) || a.album.localeCompare(b.album));
      const biggest = [...parts].sort((a, b) => b.trackCount - a.trackCount)[0];
      // Default name: the title without the disc suffix, spelled as in the biggest part.
      const cleaned = splitDiscSuffix(biggest.album).title;
      const nameOptions = [...new Set([cleaned, ...parts.map((p) => p.album)])];
      out.push({ id: candidateId(parts), base, parts, signals, nameOptions, suggestedArtist: biggest.albumArtist });
    }
  }
  return out.sort((a, b) => a.base.localeCompare(b.base));
}

// ── Jev ──

/** One request per candidate: one release or not, and which name to keep. */
export function splitQuestions(c: SplitCandidate) {
  const state = {
    album_groups: Object.fromEntries(
      c.parts.map((p, i) => [
        `p${i}`,
        {
          album: p.album,
          album_artist: p.albumArtist,
          track_count: p.trackCount,
          disc_numbers: p.discs,
          compilation: p.isCompilation,
          year: p.year,
          sample_titles: p.sampleTitles.slice(0, 6),
        },
      ])
    ),
    name_options: Object.fromEntries(c.nameOptions.map((n, i) => [`n${i}`, n])),
  };
  const questions: Record<string, JevQuestion> = {
    same: noul(
      "A music library shows each entry in `album_groups` as a separate album. Are all of them parts of one and the same release (for example the discs of one multi-disc album) that should be shown as a single album? Different albums, different editions or duplicate copies of the same disc are not one release."
    ),
    name: choice(
      "If the entries in `album_groups` are merged into one album, which name from `name_options` should the merged album keep? Prefer the release title without disc or CD numbers.",
      Object.fromEntries(c.nameOptions.map((_, i) => [`n${i}`, `The name \`name_options.n${i}\``]))
    ),
  };
  return { state, questions };
}

/**
 * Settings > Split Albums: one title under several credits of the same main artist
 * ("Falco" and "Falco, Mixer"). Jev checks that they are one release, not two albums
 * that share a title.
 */
export function creditSplitQuestions(album: string, credits: { name: string; trackCount: number; sampleTitles: string[] }[]) {
  const state = {
    album_title: album,
    credits: Object.fromEntries(
      credits.map((c, i) => [`c${i}`, { album_artist: c.name, track_count: c.trackCount, sample_titles: c.sampleTitles.slice(0, 6) }])
    ),
  };
  const questions: Record<string, JevQuestion> = {
    same: noul(
      "A music library lists the album `album_title` under each album artist in `credits`. Are they all tracks of one and the same release, split only because some tracks credit a featured or guest artist, so that they should be shown as a single album? Two different albums that happen to share a title are not one release."
    ),
  };
  return { state, questions };
}

export interface SplitVerdict {
  /** Jev's probability that the groups are one release. */
  probability: number;
  /** Name Jev would keep, or the code default when its answer is unclear. */
  keepName: string;
  keepConfidence: number | null;
}

/**
 * Read Jev's answers for one candidate. A name pick under `minNameConfidence`
 * falls back to the code default (nameOptions[0]). Returns null on missing answers.
 * ponytail: 0.5 cut-off for "likely split" lives in the UI and route; tune on real libraries
 */
export function readSplitVerdict(answers: Record<string, JevAnswer>, c: SplitCandidate, minNameConfidence = 0.4): SplitVerdict | null {
  const same = answers.same;
  if (!same || same.type !== "noul") return null;
  const name = answers.name;
  let keepName = c.nameOptions[0];
  let keepConfidence: number | null = null;
  if (name?.type === "choice") {
    const idx = parseInt(name.choice.slice(1), 10);
    keepConfidence = name.confidence;
    if (name.confidence >= minNameConfidence && c.nameOptions[idx]) keepName = c.nameOptions[idx];
  }
  return { probability: same.noul, keepName, keepConfidence };
}

export const LIKELY_SPLIT = 0.5;
