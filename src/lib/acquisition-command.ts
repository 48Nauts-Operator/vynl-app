export type TrackRequest = { videoId: string; title: string; artist?: string; album?: string; artworkUrl?: string; trackNumber?: number; discNumber?: number; wishlistId?: number };
const VIDEO_ID = /^[A-Za-z0-9_-]{6,32}$/;
export function cleanAcquisitionText(value: unknown, fallback = ""): string { return String(value ?? fallback).replace(/[\0\r\n]/g, " ").trim().slice(0, 300); }
function positiveInt(value: unknown): number | undefined { const n = Number(value); return Number.isInteger(n) && n > 0 && n <= 999 ? n : undefined; }
export function normalizeTrackRequest(input: TrackRequest): TrackRequest {
  const videoId = cleanAcquisitionText(input.videoId); const title = cleanAcquisitionText(input.title);
  if (!VIDEO_ID.test(videoId)) throw new Error("Invalid external track id");
  if (!title) throw new Error("Track title is required");
  let artworkUrl: string | undefined;
  if (input.artworkUrl) { const parsed = new URL(input.artworkUrl); if (parsed.protocol !== "https:") throw new Error("Artwork URL must use HTTPS"); artworkUrl = parsed.toString(); }
  return { videoId, title, artist: cleanAcquisitionText(input.artist) || undefined, album: cleanAcquisitionText(input.album) || undefined, artworkUrl, trackNumber: positiveInt(input.trackNumber), discNumber: positiveInt(input.discNumber), wishlistId: positiveInt(input.wishlistId) };
}
export function buildYtDlpArgs(input: TrackRequest, outputTemplate: string): string[] {
  const args = [`https://www.youtube.com/watch?v=${input.videoId}`, "--no-playlist", "--no-warnings", "-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-metadata", "--embed-thumbnail", "--convert-thumbnails", "jpg", "-o", outputTemplate];
  const metadata: Array<[string, string | number | undefined]> = [["title", input.title], ["artist", input.artist], ["album", input.album], ["track", input.trackNumber], ["disc", input.discNumber]];
  for (const [key, value] of metadata) if (value !== undefined && value !== "") args.push("--postprocessor-args", `ffmpeg:-metadata ${key}=${cleanAcquisitionText(value)}`);
  return args;
}
