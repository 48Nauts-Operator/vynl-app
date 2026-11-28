export interface MatchRow {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  genre?: string | null;
  genreRefined?: string | null;
  styleTags?: string | null;
}

function has(value: string | null | undefined, q: string): boolean {
  return !!value && value.toLowerCase().includes(q);
}

/** Which fields of a track matched the query, as display labels. */
export function matchedFields(row: MatchRow, query: string): string[] {
  const q = query.toLowerCase();
  const out: string[] = [];
  if (has(row.title, q)) out.push("title");
  if (has(row.artist, q)) out.push("artist");
  if (has(row.album, q)) out.push("album");
  if (has(row.genre, q)) out.push(`genre: ${row.genre}`);
  if (has(row.genreRefined, q)) out.push(row.genreRefined as string);
  if (row.styleTags) {
    try {
      const tags: unknown = JSON.parse(row.styleTags);
      if (Array.isArray(tags)) {
        for (const tag of tags) {
          if (typeof tag === "string" && has(tag, q)) out.push(`style: ${tag}`);
        }
      }
    } catch {
      // invalid JSON ignored
    }
  }
  return out;
}
