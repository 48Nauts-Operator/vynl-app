"use client";

import { useEffect, useState } from "react";
import type { ExternalSource } from "@/lib/external-source";

export interface AcquisitionJobState {
  status: string;
  progress: number;
  phase: string;
  error?: string;
}

export async function startDownload(r: {
  source: ExternalSource;
  externalId: string;
  title: string;
  artist?: string;
  thumbnail?: string;
}): Promise<{ id: string }> {
  const res = await fetch("/api/acquisition/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: r.source,
      sourceId: r.externalId,
      title: r.title,
      artist: r.artist || undefined,
      artworkUrl: r.thumbnail?.startsWith("https://") ? r.thumbnail : undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.job?.id) throw new Error(data.error || "Could not start download");
  return { id: String(data.job.id) };
}

export function useAcquisitionJob(jobId: string | null): AcquisitionJobState | null {
  const [state, setState] = useState<AcquisitionJobState | null>(null);

  useEffect(() => {
    setState(null);
    if (!jobId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      let done = false;
      try {
        const res = await fetch(`/api/acquisition/jobs/${encodeURIComponent(jobId)}`);
        if (stopped) return;
        if (res.status === 404) {
          done = true;
          setState({ status: "error", progress: 0, phase: "", error: "Job not found" });
        } else if (res.ok) {
          const j = (await res.json()).job;
          if (stopped) return;
          if (j) {
            done = j.status === "complete" || j.status === "error";
            setState({
              status: j.status,
              progress: Number(j.progress) || 0,
              phase: j.phase || "",
              error: j.error || undefined,
            });
          }
        }
        // other failures: transient, keep polling
      } catch {
        if (stopped) return;
      }
      if (!done && !stopped) timer = setTimeout(poll, 2000);
    };

    poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  return state;
}
