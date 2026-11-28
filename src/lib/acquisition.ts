import "server-only";

import { spawn } from "node:child_process";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { eq, desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { acquisitionJobs, wishList, type AcquisitionJob } from "@/lib/db/schema";
import { buildYtDlpArgs, cleanAcquisitionText as cleanText, normalizeTrackRequest, type TrackRequest } from "@/lib/acquisition-command";
import { parseSearchLine, searchArgs, sourceUrl, type ExternalSource, type ExternalTrack } from "@/lib/external-source";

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

export async function searchExternal(source: ExternalSource, query: string, limit = 12): Promise<ExternalTrack[]> {
  const term = cleanText(query);
  if (term.length < 2) throw new Error("Search query must contain at least 2 characters");
  const count = Math.max(1, Math.min(25, positiveInt(limit) || 12));
  const { stdout } = await run("yt-dlp", searchArgs(source, term, count), 30_000);
  return stdout.split("\n").flatMap((line) => parseSearchLine(source, line) ?? []);
}

export function openAudioStream(source: ExternalSource, id: string, signal: AbortSignal): ReadableStream<Uint8Array> {
  const url = sourceUrl(source, id);
  let kill = () => {};
  let resume = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const ytdlp = spawn("yt-dlp", ["-f", "bestaudio", "--no-playlist", "--no-warnings", "-o", "-", url], { shell: false });
      const ffmpeg = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vn", "-f", "mp3", "-b:a", "320k", "pipe:1"], { shell: false });
      let finished = false;
      let stderr = "";
      const tail = (chunk: unknown) => { stderr = (stderr + String(chunk)).slice(-500); };
      resume = () => { ffmpeg.stdout.resume(); };
      kill = () => { finished = true; ytdlp.kill("SIGKILL"); ffmpeg.kill("SIGKILL"); };
      const fail = (reason: string) => {
        if (finished) return;
        kill();
        console.error(`[stream] ${source}/${id} ${reason}: ${stderr}`);
        controller.error(new Error("Stream failed"));
      };
      ytdlp.stderr.on("data", tail);
      ffmpeg.stderr.on("data", tail);
      ytdlp.stdout.pipe(ffmpeg.stdin);
      ytdlp.stdout.on("error", () => {});
      ffmpeg.stdin.on("error", () => {});
      ytdlp.once("error", (e) => fail(String(e)));
      ffmpeg.once("error", (e) => fail(String(e)));
      ytdlp.once("close", (code) => { if (code !== 0) fail(`yt-dlp exited ${code}`); });
      ffmpeg.stdout.on("data", (chunk: Buffer) => {
        if (finished) return;
        controller.enqueue(new Uint8Array(chunk));
        if ((controller.desiredSize ?? 1) <= 0) ffmpeg.stdout.pause();
      });
      ffmpeg.stdout.once("end", () => {
        // ffmpeg's exit code is only known at close; wait for it before closing the stream.
        ffmpeg.once("close", (code) => {
          if (finished) return;
          if (code !== 0) return fail(`ffmpeg exited ${code}`);
          finished = true;
          controller.close();
        });
      });
      if (signal.aborted) kill();
      else signal.addEventListener("abort", () => kill(), { once: true });
    },
    pull() { resume(); },
    cancel() { kill(); },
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
    // Only now is the staged copy disposable: Beets imported it and the rescan succeeded.
    await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  } catch (error) {
    // Keep the staging directory: the downloaded file may be the only copy.
    const reason = error instanceof Error ? error.message : String(error);
    updateJob(id, { status: "error", phase: "error", error: `${reason} Staged file kept at ${jobDir}`, outputPath: jobDir, completedAt: new Date().toISOString() });
    if (input.wishlistId) db.update(wishList).set({ status: "pending" }).where(eq(wishList.id, input.wishlistId)).run();
  }
}

export function startTrackAcquisition(raw: TrackRequest): AcquisitionJob {
  const input = normalizeTrackRequest(raw);
  const id = crypto.randomUUID();
  db.insert(acquisitionJobs).values({
    id, kind: "track", source: input.source, sourceId: input.sourceId, title: input.title, artist: input.artist,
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
