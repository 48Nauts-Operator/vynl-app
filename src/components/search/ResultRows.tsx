"use client";

import React, { useRef, useState } from "react";
import { Play, ListPlus, Download, Check, Radio, Music } from "lucide-react";
import { usePlayerStore, type Track } from "@/store/player";
import { startDownload, useAcquisitionJob } from "@/lib/acquisition-client";
import type { ExternalSource } from "@/lib/external-source";
import type { WebFlag } from "@/lib/web-flags";
import { JevFlags } from "@/components/search/JevFlags";
import { DownloadMetadataForm } from "@/components/search/DownloadMetadataForm";

export interface SearchResult {
  source: "local" | "spotify" | "youtube" | "soundcloud" | "radio";
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  coverPath?: string;
  trackId?: number;
  filePath?: string;
  streamUrl?: string;
  externalId?: string;
  thumbnail?: string;
  matchedOn?: string[];
  flags?: WebFlag[];
}

export function formatDuration(s?: number): string {
  if (!s || s <= 0) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function toTrack(r: SearchResult): Track {
  if (r.source === "youtube" || r.source === "soundcloud") {
    return {
      id: 0,
      title: r.title,
      artist: r.artist,
      album: "",
      duration: r.duration || 0,
      coverPath: r.thumbnail,
      source: r.source,
      sourceId: r.externalId,
      streamUrl: r.streamUrl,
    };
  }
  return {
    id: r.trackId || 0,
    title: r.title,
    artist: r.artist,
    album: r.album || "",
    duration: r.duration || 0,
    filePath: r.filePath,
    coverPath: r.coverPath,
    source: r.source,
    streamUrl: r.streamUrl,
  };
}

export function ProgressRing({ pct, indeterminate }: { pct: number; indeterminate: boolean }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 36 36" className={`h-9 w-9 -rotate-90 ${indeterminate ? "animate-spin" : ""}`} aria-label="Download progress" data-progress={pct}>
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" className="stroke-accent/25" />
      <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-accent"
        strokeDasharray={c} strokeDashoffset={c * (1 - (indeterminate ? 0.25 : Math.min(100, Math.max(0, pct)) / 100))} />
    </svg>
  );
}

const slot = "h-9 w-9 shrink-0 rounded-full flex items-center justify-center transition-colors";

export function LocalRow({ r }: { r: SearchResult }) {
  const setTrack = usePlayerStore((s) => s.setTrack);
  return (
    <button
      onClick={() => setTrack(toTrack(r))}
      className="w-full flex items-center gap-3 rounded-lg p-2 text-left hover:bg-secondary/60 transition-colors"
    >
      <div className="h-11 w-11 shrink-0 rounded bg-secondary flex items-center justify-center overflow-hidden">
        {r.coverPath ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.coverPath} alt="" className="h-full w-full object-cover" />
        ) : (
          <Music className="h-4 w-4 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{r.title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {[r.artist, r.album].filter(Boolean).join(" · ")}
        </p>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatDuration(r.duration)}</span>
    </button>
  );
}

export function RadioRow({ r }: { r: SearchResult }) {
  const setTrack = usePlayerStore((s) => s.setTrack);
  return (
    <button
      onClick={() => setTrack(toTrack(r))}
      className="w-full flex items-center gap-3 rounded-lg p-2 text-left hover:bg-secondary/60 transition-colors"
    >
      <div className="h-11 w-11 shrink-0 rounded-full bg-accent/15 flex items-center justify-center">
        <Radio className="h-4 w-4 text-accent" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{r.title}</p>
        <p className="truncate text-xs text-muted-foreground">{r.artist}</p>
      </div>
      <span className="shrink-0 text-[11px] font-semibold tracking-wider text-accent">LIVE</span>
    </button>
  );
}

export function ExternalRow({ r }: { r: SearchResult }) {
  const setTrack = usePlayerStore((s) => s.setTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const [jobId, setJobId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [editing, setEditing] = useState(false);
  const inFlight = useRef(false);
  const job = useAcquisitionJob(jobId);

  const source = r.source as ExternalSource;
  const complete = job?.status === "complete";
  const running = starting || (!!jobId && !complete && job?.status !== "error");
  const error = startError || (job?.status === "error" ? job.error || "Download failed" : null);
  const pct = Math.round(job?.progress ?? 0);

  const download = async (meta: { title: string; artist: string }) => {
    if (!r.externalId || running || complete || inFlight.current) return;
    setEditing(false);
    inFlight.current = true;
    setStartError(null);
    setStarting(true);
    try {
      const { id } = await startDownload({
        source,
        externalId: r.externalId,
        title: meta.title,
        artist: meta.artist,
        thumbnail: r.thumbnail,
      });
      setJobId(id);
    } catch (e) {
      setStartError(e instanceof Error ? e.message : "Could not start download");
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-3 rounded-lg p-2 hover:bg-secondary/60 transition-colors">
        <div className="relative h-12 w-[88px] shrink-0 overflow-hidden rounded bg-secondary">
          {r.thumbnail && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" />
          )}
          {!!r.duration && (
            <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 text-[10px] font-medium tabular-nums">
              {formatDuration(r.duration)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-medium">
            <span className="truncate">{r.title}</span>
            {!!r.duration && r.duration > 1200 && (
              <span className="shrink-0 rounded border border-accent/60 px-1 text-[10px] font-semibold text-accent">MIX</span>
            )}
            <JevFlags flags={r.flags} />
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {r.artist}
            {running && !!job && (
              <span className="text-accent"> · Downloading {pct}%{job.phase ? ` · ${job.phase}` : ""}</span>
            )}
            {complete && <span className="text-primary"> · Added to library</span>}
            {error && <span className="text-destructive"> · {error}</span>}
          </p>
        </div>
        <div className="flex w-[132px] shrink-0 items-center justify-end gap-2">
          <button aria-label="Play" onClick={() => setTrack(toTrack(r))} className={`${slot} bg-primary text-primary-foreground hover:bg-primary/85`}>
            <Play className="h-4 w-4 fill-current" />
          </button>
          <button aria-label="Add to queue" onClick={() => addToQueue(toTrack(r))} className={`${slot} bg-secondary hover:bg-secondary/70`}>
            <ListPlus className="h-4 w-4" />
          </button>
          <button
            aria-label={complete ? "Added to library" : running ? "Downloading" : "Download"}
            onClick={() => setEditing((v) => !v)}
            disabled={running || complete}
            className={`${slot} ${complete ? "bg-primary/20 text-primary" : "bg-secondary hover:bg-secondary/70"} `}
          >
            {complete ? <Check className="h-4 w-4" /> : running ? <ProgressRing pct={pct} indeterminate={!job} /> : <Download className="h-4 w-4" />}
          </button>
        </div>
      </div>
      {editing && <DownloadMetadataForm title={r.title} artist={r.artist} onConfirm={download} onCancel={() => setEditing(false)} />}
    </div>
  );
}
