/**
 * VYNL-22: get a split album (e.g. "X" with Disc 1+2 and "X [Disc 3]") ready
 * for the existing merge-split-album action, which only merges groups that
 * already share one album name. This renames the other parts to the kept name
 * in Vynl and in the Beets DB, after safety checks. It never touches files;
 * mergeSplitAlbum then moves them (no deletes).
 *
 * Takes plain SQLite handles (better-sqlite3 in the app, node:sqlite in tests).
 */
import path from "path";
import { splitDiscSuffix } from "./library-checks.ts";
import { beetsPathCandidates, type RemapRule } from "./beets-db.ts";

interface Stmt {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}
export interface SqlDb {
  prepare(sql: string): Stmt;
}

export interface MergePart {
  album: string;
  albumArtist: string;
}

export interface PrepareOptions {
  libraryPath: string;
  remap: RemapRule[];
  fileExists: (p: string) => boolean;
  batchId: string;
}

export type PrepareResult =
  | { ok: true; trackIds: number[]; renamedTracks: number; beetsItemsRenamed: number; beetsAlbumsRenamed: number; beetsError?: string }
  | { ok: false; error: string };

interface TrackRow {
  id: number;
  file_path: string;
  album: string;
  album_artist: string | null;
  user_overridden_fields: string | null;
}

function mergeOverrides(raw: string | null, add: string[]): string {
  let existing: string[] = [];
  try {
    const parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) existing = parsed.filter((s) => typeof s === "string");
  } catch {
    /* malformed: start fresh */
  }
  return JSON.stringify([...new Set([...existing, ...add])]);
}

/**
 * Check and rename. Refuses (ok: false, nothing written) when the kept name is
 * not one of the parts' names, another album already uses it, a file is
 * missing, or two files would land on the same path in the merged folder.
 */
export function prepareSplitMerge(
  vynl: SqlDb,
  beets: SqlDb | null,
  parts: MergePart[],
  targetAlbum: string,
  primaryArtist: string,
  opts: PrepareOptions
): PrepareResult {
  const keys = new Set(parts.map((p) => `${p.albumArtist}\u0000${p.album}`));
  if (parts.length < 2 || keys.size !== parts.length) return { ok: false, error: "Need at least two different album groups" };
  const allowedNames = new Set(parts.flatMap((p) => [p.album, splitDiscSuffix(p.album).title]));
  if (!allowedNames.has(targetAlbum)) return { ok: false, error: `"${targetAlbum}" is not a name of one of the groups` };
  if (!parts.some((p) => p.albumArtist === primaryArtist)) return { ok: false, error: `"${primaryArtist}" is not an album artist of the groups` };

  const tracks: TrackRow[] = [];
  const byPart = vynl.prepare(
    `SELECT id, file_path, album, album_artist, user_overridden_fields FROM tracks
     WHERE source = 'local' AND album = ? AND COALESCE(album_artist, artist) = ?`
  );
  for (const p of parts) {
    const rows = byPart.all(p.album, p.albumArtist) as TrackRow[];
    if (rows.length === 0) return { ok: false, error: `No tracks found for "${p.album}" by ${p.albumArtist}; reload the check` };
    tracks.push(...rows);
  }
  const ids = new Set(tracks.map((t) => t.id));

  // mergeSplitAlbum takes every track called targetAlbum, so nothing else may carry that name.
  const sameName = vynl.prepare(`SELECT id FROM tracks WHERE album = ?`).all(targetAlbum) as { id: number }[];
  const foreign = sameName.filter((r) => !ids.has(r.id)).length;
  if (foreign > 0) return { ok: false, error: `${foreign} other track(s) are already in an album called "${targetAlbum}"; merge by hand` };

  const missing = tracks.filter((t) => !opts.fileExists(t.file_path)).length;
  if (missing > 0) return { ok: false, error: `${missing} file(s) of these albums are missing on disk; run Clean Missing Files first` };

  // mergeSplitAlbum moves every file to <library>/<artist>/<album>/<basename>.
  // ponytail: refuses on a name clash instead of renaming files (e.g. "01 Intro.mp3" on two discs)
  const targetDir = path.join(opts.libraryPath, primaryArtist, targetAlbum);
  const own = new Set(tracks.map((t) => t.file_path));
  const dest = new Map<string, string>();
  for (const t of tracks) {
    const to = path.join(targetDir, path.basename(t.file_path));
    const other = dest.get(to);
    if (other && other !== t.file_path) return { ok: false, error: `Two files would both become ${to}; rename one first` };
    dest.set(to, t.file_path);
    if (to !== t.file_path && !own.has(to) && opts.fileExists(to)) return { ok: false, error: `${to} already exists` };
  }

  // Beets: find each renamed track's item; refuse if Beets has other items with the kept name.
  const beetsItems: { id: number; albumId: number | null }[] = [];
  if (beets) {
    const find = beets.prepare(`SELECT id, album_id FROM items WHERE path = ? OR path = ?`);
    const matched = new Set<number>();
    for (const t of tracks) {
      for (const p of beetsPathCandidates(t.file_path, opts.libraryPath, opts.remap)) {
        const row = find.get(Buffer.from(p, "utf-8"), p) as { id: number; album_id: number | null } | undefined;
        if (!row) continue;
        matched.add(row.id);
        if (t.album !== targetAlbum) beetsItems.push({ id: row.id, albumId: row.album_id });
        break;
      }
    }
    const beetsSame = beets.prepare(`SELECT id FROM items WHERE album = ?`).all(targetAlbum) as { id: number }[];
    const beetsForeign = beetsSame.filter((r) => !matched.has(r.id)).length;
    if (beetsForeign > 0) return { ok: false, error: `Beets has ${beetsForeign} other item(s) in an album called "${targetAlbum}"; merge by hand` };
  }

  // Vynl: rename, mark the fields as user edits so scans keep them, audit each change.
  const audit = vynl.prepare(
    `INSERT INTO metadata_edits (track_id, field_name, old_value, new_value, edit_batch_id) VALUES (?, ?, ?, ?, ?)`
  );
  const update = vynl.prepare(`UPDATE tracks SET album = ?, album_artist = ?, user_overridden_fields = ? WHERE id = ?`);
  let renamedTracks = 0;
  vynl.prepare("BEGIN").run();
  try {
    for (const t of tracks) {
      const changed: string[] = [];
      if (t.album !== targetAlbum) {
        audit.run(t.id, "album", t.album, targetAlbum, opts.batchId);
        changed.push("album");
      }
      if (t.album_artist !== primaryArtist) {
        audit.run(t.id, "album_artist", t.album_artist, primaryArtist, opts.batchId);
        changed.push("album_artist");
      }
      if (changed.length === 0) continue;
      update.run(targetAlbum, primaryArtist, mergeOverrides(t.user_overridden_fields, changed), t.id);
      if (changed.includes("album")) renamedTracks++;
    }
    vynl.prepare("COMMIT").run();
  } catch (err) {
    vynl.prepare("ROLLBACK").run();
    return { ok: false, error: `Vynl update failed: ${String(err)}` };
  }

  // Beets: rename the items, then each album row whose items all carry the kept name now.
  let beetsAlbumsRenamed = 0;
  let beetsError: string | undefined;
  if (beets && beetsItems.length > 0) {
    try {
      const setItem = beets.prepare(`UPDATE items SET album = ? WHERE id = ?`);
      for (const it of beetsItems) setItem.run(targetAlbum, it.id);
      const others = beets.prepare(`SELECT COUNT(*) AS n FROM items WHERE album_id = ? AND album != ?`);
      const setAlbum = beets.prepare(`UPDATE albums SET album = ? WHERE id = ?`);
      for (const albumId of new Set(beetsItems.map((i) => i.albumId).filter((x): x is number => x != null))) {
        if ((others.get(albumId, targetAlbum) as { n: number }).n === 0) {
          setAlbum.run(targetAlbum, albumId);
          beetsAlbumsRenamed++;
        }
      }
    } catch (err) {
      // Same as mergeSplitAlbum: a Beets error is reported, not fatal.
      beetsError = String(err);
    }
  }

  return { ok: true, trackIds: [...ids], renamedTracks, beetsItemsRenamed: beetsError ? 0 : beetsItems.length, beetsAlbumsRenamed, beetsError };
}
