export type ExternalSource = "youtube" | "soundcloud";
export const EXTERNAL_SOURCES: readonly ExternalSource[] = ["youtube", "soundcloud"];
export type ExternalTrack = { source: ExternalSource; id: string; title: string; artist: string | null; duration: number | null; thumbnail: string | null; url: string };

const ID_PATTERNS: Record<ExternalSource, RegExp> = { youtube: /^[A-Za-z0-9_-]{6,32}$/, soundcloud: /^\d{1,20}$/ };

export function cleanAcquisitionText(value: unknown, fallback = ""): string { return String(value ?? fallback).replace(/[\0\r\n]/g, " ").trim().slice(0, 300); }

function isSource(source: string): source is ExternalSource { return (EXTERNAL_SOURCES as readonly string[]).includes(source); }

export function isValidSourceId(source: ExternalSource, id: string): boolean {
  return isSource(source) && typeof id === "string" && ID_PATTERNS[source].test(id);
}

export function sourceUrl(source: ExternalSource, id: string): string {
  if (!isValidSourceId(source, id)) throw new Error("Invalid external track id");
  return source === "youtube" ? `https://www.youtube.com/watch?v=${id}` : `https://api.soundcloud.com/tracks/${id}`;
}

export function searchArgs(source: ExternalSource, query: string, count: number): string[] {
  const n = Math.min(25, Math.max(1, Math.floor(Number(count)) || 1));
  const prefix = source === "youtube" ? "ytsearch" : "scsearch";
  return [`${prefix}${n}:${cleanAcquisitionText(query)}`, "--dump-json", "--flat-playlist", "--no-warnings", "--ignore-errors", "--no-playlist"];
}

// Prefer the 500x500 rendition; "original" can be several MB. Fall back to the last https entry.
export function pickThumbnail(thumbnails: unknown[]): string | null {
  const entries = thumbnails.filter((t): t is { id?: unknown; url: string } => !!t && typeof (t as { url?: unknown }).url === "string" && (t as { url: string }).url.startsWith("https://"));
  return (entries.find((t) => t.id === "t500x500") ?? entries[entries.length - 1])?.url ?? null;
}

export function parseSearchLine(source: ExternalSource, line: string): ExternalTrack | null {
  if (!line.trim()) return null;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(line); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? "");
  if (!isValidSourceId(source, id)) return null;
  const artist = cleanAcquisitionText(raw.channel || raw.uploader) || null;
  const duration = typeof raw.duration === "number" && Number.isFinite(raw.duration) ? raw.duration : null;
  let thumbnail: string | null = null;
  if (source === "youtube") thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  else if (Array.isArray(raw.thumbnails) && raw.thumbnails.length) thumbnail = pickThumbnail(raw.thumbnails);
  return { source, id, title: cleanAcquisitionText(raw.title, "Untitled"), artist, duration, thumbnail, url: sourceUrl(source, id) };
}

export function streamPath(source: ExternalSource, id: string): string { return `/api/stream/${source}/${id}.mp3`; }

export function parseStreamParams(source: string, idWithExt: string): { source: ExternalSource; id: string } | null {
  if (!isSource(source) || !idWithExt.endsWith(".mp3")) return null;
  const id = idWithExt.slice(0, -4);
  return isValidSourceId(source, id) ? { source, id } : null;
}
