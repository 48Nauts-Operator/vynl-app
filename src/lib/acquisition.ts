import "server-only";

import { spawn } from "node:child_process";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { eq, desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { acquisitionJobs, wishList, type AcquisitionJob } from "@/lib/db/schema";
import { buildYtDlpArgs, cleanAcquisitionText as cleanText, normalizeTrackRequest, type TrackRequest } from "@/lib/acquisition-command";

export type ExternalTrack = {
  id: string;
  title: string;
  artist: string | null;
  duration: number | null;
  thumbnail: string | null;
  url: string;
};

const VIDEO_ID = /^[A-Za-z0-9_-]{6,32}$/;
const STAGING_ROOT = path.resolve(
  process.env.VYNL_ACQUISITION_STAGING || path.join(process.env.VYNL_DB_DIR || process.cwd(), "acquisition-staging")
);

function run(command: string, args: string[], timeout: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeout);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${command} exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

function positiveInt(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 999 ? number : undefined;
}

export async function searchExternalTracks(query: string, limit = 12): Promise<ExternalTrack[]> {
  const term = cleanText(query);
  if (term.length < 2) throw new Error("Search query must contain at least 2 characters");
  const count = Math.max(1, Math.min(25, positiveInt(limit) || 12));
  const { stdout } = await run("yt-dlp", [
    `ytsearch${count}:${term}`,
    "--dump-json", "--flat-playlist", "--no-warnings", "--ignore-errors", "--no-playlist",
  ], 30_000);
  return stdout.split("\n").flatMap((line): ExternalTrack[] => {
    if (!line.trim()) return [];
    try {
      const item = JSON.parse(line) as Record<string, unknown>;
      const id = cleanText(item.id);
      if (!VIDEO_ID.test(id)) return [];
      return [{
        id,
        title: cleanText(item.title, "Untitled"),
        artist: cleanText(item.channel || item.uploader) || null,
        duration: typeof item.duration === "number" ? item.duration : null,
        thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        url: `https://www.youtube.com/watch?v=${id}`,
      }];
    } catch { return []; }
  });
}

function updateJob(id: string, values: Partial<typeof acquisitionJobs.$inferInsert>) {
  db.update(acquisitionJobs).set({ ...values, updatedAt: new Date().toISOString() }).where(eq(acquisitionJobs.id, id)).run();
}

async function ingestTrack(id: string, input: TrackRequest) {
  const jobDir = path.resolve(STAGING_ROOT, id);
  if (!jobDir.startsWith(`${STAGING_ROOT}${path.sep}`)) throw new Error("Unsafe staging path");
  await mkdir(jobDir, { recursive: true });
  try {
    updateJob(id, { status: "running", phase: "downloading", progress: 10, message: "Downloading selected track" });
    const args = buildYtDlpArgs(input, path.join(jobDir, "source.%(ext)s"));
    await run("yt-dlp", args, 30 * 60_000);

    const files = (await readdir(jobDir)).filter((name) => name.toLowerCase().endsWith(".mp3"));
    if (files.length !== 1) throw new Error("Download did not produce exactly one audio file");
    updateJob(id, { phase: "importing", progress: 65, message: "Importing through Beets" });
    await run("beet", ["import", "--noautotag", "--move", path.join(jobDir, files[0])], 10 * 60_000);

    updateJob(id, { phase: "scanning", progress: 90, message: "Refreshing Vynl library" });
    const baseUrl = process.env.VYNL_HOST || "http://localhost:3101";
    const response = await fetch(`${baseUrl}/api/library/scan?adapter=beets`, { method: "POST" });
    if (!response.ok) throw new Error(`Library rescan failed (${response.status})`);
    updateJob(id, {
      status: "complete", phase: "complete", progress: 100, message: "Track imported and library refreshed",
      completedAt: new Date().toISOString(),
    });
    if (input.wishlistId) db.update(wishList).set({ status: "completed" }).where(eq(wishList.id, input.wishlistId)).run();
  } catch (error) {
    updateJob(id, { status: "error", phase: "error", error: error instanceof Error ? error.message : String(error), completedAt: new Date().toISOString() });
    if (input.wishlistId) db.update(wishList).set({ status: "pending" }).where(eq(wishList.id, input.wishlistId)).run();
  } finally {
    await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function startTrackAcquisition(raw: TrackRequest): AcquisitionJob {
  const input = normalizeTrackRequest(raw);
  const id = crypto.randomUUID();
  db.insert(acquisitionJobs).values({
    id, kind: "track", sourceId: input.videoId, title: input.title, artist: input.artist,
    album: input.album, artworkUrl: input.artworkUrl, trackNumber: input.trackNumber,
    discNumber: input.discNumber, wishlistId: input.wishlistId, status: "queued", phase: "queued",
  }).run();
  if (input.wishlistId) db.update(wishList).set({ status: "downloading" }).where(eq(wishList.id, input.wishlistId)).run();
  void ingestTrack(id, input);
  return db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, id)).get()!;
}

export function listAcquisitionJobs(): AcquisitionJob[] {
  return db.select().from(acquisitionJobs).orderBy(desc(acquisitionJobs.createdAt)).limit(50).all();
}

export function getAcquisitionJob(id: string): AcquisitionJob | undefined {
  return db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, id)).get();
}
