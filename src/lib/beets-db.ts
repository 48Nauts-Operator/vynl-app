import path from "path";

export interface RemapRule {
  from: string;
  to: string;
}

/** BEETS_PATH_REMAP: "/Volumes/Music::/music;/Volumes/Music-1::/music" (Beets path prefix :: container prefix). */
export function parseRemap(value: string | undefined): RemapRule[] {
  const rules: RemapRule[] = [];
  for (const rule of (value || "").split(";")) {
    const [from, to] = rule.split("::");
    if (from && to) rules.push({ from, to });
  }
  return rules;
}

/**
 * Every form a Vynl file path can have in Beets' items.path: as is, with a
 * remap undone (Vynl sees /music/..., Beets stored /Volumes/Music/...), and
 * relative to the library folder (Beets 2.x inside its `directory`).
 */
export function beetsPathCandidates(filePath: string, libraryPath: string | undefined, rules: RemapRule[]): string[] {
  const out = new Set([filePath]);
  for (const r of rules) {
    if (filePath.startsWith(r.to + "/")) out.add(r.from + filePath.slice(r.to.length));
  }
  if (libraryPath) {
    const rel = path.relative(libraryPath, filePath);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) out.add(rel);
  }
  return [...out];
}

/**
 * The library-scan SELECT for whatever Beets schema is present. `itemCols` and
 * `albumCols` are the column names of Beets' items and albums tables.
 */
export function scanQuery(itemCols: string[], albumCols: string[]): string {
  const items = new Set(itemCols);
  // Beets 2.x replaced items.genre with the multi-valued items.genres. A migrated
  // DB keeps the old column but stops updating it, so prefer genres.
  const genreExpr = (t: string) =>
    items.has("genres") && items.has("genre") ? `COALESCE(NULLIF(${t}genres, ''), ${t}genre)`
    : items.has("genres") ? `${t}genres` : items.has("genre") ? `${t}genre` : "NULL";
  const isrc = (t: string) => (items.has("isrc") ? `${t}isrc` : "NULL as isrc");

  // artpath may be on items (old Beets) or albums (Beets 2.x)
  if (items.has("artpath") || !albumCols.includes("artpath")) {
    return `
          SELECT id, title, artist, album, albumartist, ${genreExpr("")} as genre, year,
                 track, disc, comp, length, path, format, bitrate, samplerate,
                 ${items.has("artpath") ? "artpath" : "NULL as artpath"},
                 ${isrc("")}
          FROM items
          ORDER BY albumartist, album, disc, track`;
  }
  return `
          SELECT items.id, items.title, items.artist, items.album, items.albumartist,
                 ${genreExpr("items.")} as genre, items.year, items.track, items.disc, items.comp, items.length,
                 items.path, items.format, items.bitrate, items.samplerate,
                 albums.artpath,
                 ${isrc("items.")}
          FROM items
          LEFT JOIN albums ON items.album_id = albums.id
          ORDER BY items.albumartist, items.album, items.disc, items.track`;
}
