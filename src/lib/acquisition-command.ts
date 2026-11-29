export type TrackRequest = { source: ExternalSource; sourceId: string; title: string; artist?: string; album?: string; artworkUrl?: string; trackNumber?: number; discNumber?: number; wishlistId?: number };
export { cleanAcquisitionText } from "./external-source.ts";
import { cleanAcquisitionText, isValidSourceId, sourceUrl, type ExternalSource } from "./external-source.ts";
function positiveInt(value: unknown): number | undefined { const n = Number(value); return Number.isInteger(n) && n > 0 && n <= 999 ? n : undefined; }
export function normalizeTrackRequest(input: TrackRequest): TrackRequest {
  const sourceId = cleanAcquisitionText(input.sourceId); const title = cleanAcquisitionText(input.title);
  if (!isValidSourceId(input.source, sourceId)) throw new Error("Invalid external track id");
  if (!title) throw new Error("Track title is required");
  let artworkUrl: string | undefined;
  if (input.artworkUrl) { const parsed = new URL(input.artworkUrl); if (parsed.protocol !== "https:") throw new Error("Artwork URL must use HTTPS"); artworkUrl = parsed.toString(); }
  return { source: input.source, sourceId, title, artist: cleanAcquisitionText(input.artist) || undefined, album: cleanAcquisitionText(input.album) || undefined, artworkUrl, trackNumber: positiveInt(input.trackNumber), discNumber: positiveInt(input.discNumber), wishlistId: positiveInt(input.wishlistId) };
}
// yt-dlp splits --postprocessor-args with shlex; quote so values with spaces/quotes stay one token. No shell is involved.
function shellQuote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'`; }
export function buildYtDlpArgs(input: TrackRequest, outputTemplate: string): string[] {
  const args = [sourceUrl(input.source, input.sourceId), "--no-playlist", "--no-warnings", "-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-metadata", "--embed-thumbnail", "--convert-thumbnails", "jpg", "-o", outputTemplate];
  const metadata: Array<[string, string | number | undefined]> = [["title", input.title], ["artist", input.artist], ["album", input.album], ["track", input.trackNumber], ["disc", input.discNumber]];
  for (const [key, value] of metadata) if (value !== undefined && value !== "") args.push("--postprocessor-args", `ffmpeg:-metadata ${shellQuote(`${key}=${cleanAcquisitionText(value)}`)}`);
  return args;
}
