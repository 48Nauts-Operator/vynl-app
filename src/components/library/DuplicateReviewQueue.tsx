"use client";

// VYNL-18: near-duplicates Jev proposed; the user keeps both or moves one to FireStorage.
import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, Sparkles, Check, Archive } from "lucide-react";
import { formatDuration, formatFileSize } from "@/lib/utils";

interface QueueTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  year: number | null;
  format: string | null;
  bitrate: number | null;
  fileSize: number | null;
  filePath: string;
}

interface PendingPair {
  id: number;
  pSame: number;
  versionVerdict: string | null;
  source: string;
  a: QueueTrack;
  b: QueueTrack;
}

interface ScanResult {
  skipped?: string;
  candidates: number;
  asked: number;
  queued: number;
  rejected: number;
  remaining: number;
  failures: string[];
}

function TrackSide({ t, onRemove, busy }: { t: QueueTrack; onRemove: () => void; busy: boolean }) {
  return (
    <div className="flex-1 min-w-0 p-3 rounded bg-secondary/20 border border-border space-y-1">
      <p className="text-sm font-medium truncate">{t.title}</p>
      <p className="text-xs text-muted-foreground truncate">
        {t.artist} · {t.album}
        {t.year ? ` (${t.year})` : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        {formatDuration(t.duration)} · {t.format || "?"}
        {t.bitrate ? ` · ${Math.round(t.bitrate / 1000)} kbps` : ""}
        {t.fileSize ? ` · ${formatFileSize(t.fileSize)}` : ""}
      </p>
      <p className="text-[11px] text-muted-foreground/70 truncate" title={t.filePath}>
        {t.filePath}
      </p>
      <Button size="sm" variant="outline" className="mt-1" disabled={busy} onClick={onRemove}>
        <Archive className="h-3.5 w-3.5 mr-1" /> Remove this copy
      </Button>
    </div>
  );
}

export function DuplicateReviewQueue() {
  const [jevActive, setJevActive] = useState<boolean | null>(null);
  const [pending, setPending] = useState<PendingPair[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/library/duplicates/review");
      const data = await res.json();
      if (data.error) throw new Error(data.details || data.error);
      setJevActive(!!data.jevActive);
      setPending(data.pending || []);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await fetch("/api/library/duplicates/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan" }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.details || data.error);
      setScan(data);
      await load();
    } catch (err) {
      setError(String(err));
    } finally {
      setScanning(false);
    }
  };

  const decide = async (pair: PendingPair, decision: "keep" | "remove", remove?: QueueTrack) => {
    if (decision === "remove" && remove) {
      const ok = window.confirm(
        `Move "${remove.title}" (${remove.format || "?"}, ${remove.album}) to FireStorage?\n\nThe file leaves the library and can be restored from FireStorage.`
      );
      if (!ok) return;
    }
    setBusyId(pair.id);
    setError(null);
    try {
      const res = await fetch("/api/library/duplicates/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decide", id: pair.id, decision, removeTrackId: remove?.id }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.details || data.error);
      await load();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  };

  if (jevActive === null && !error) return null;

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold mb-1">Near-Duplicate Review</h3>
            <p className="text-sm text-muted-foreground">
              Jev checks tracks with the same artist, a similar title and length, and proposes pairs that look like the
              same recording. Nothing is removed until you decide; removed copies go to FireStorage.
            </p>
          </div>
          <Button onClick={runScan} disabled={!jevActive || scanning}>
            {scanning ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Sparkles className="h-4 w-4 mr-2" />}
            {scanning ? "Asking Jev..." : "Find near-duplicates"}
          </Button>
        </div>

        {jevActive === false && (
          <p className="text-sm text-muted-foreground">
            Jev is off. Turn it on in{" "}
            <Link href="/settings" className="underline">
              Settings
            </Link>{" "}
            to get near-duplicate suggestions.
          </p>
        )}

        {error && <p className="text-sm text-red-400">{error}</p>}

        {scan && !scan.skipped && (
          <p className="text-sm text-muted-foreground">
            {scan.candidates} new candidate pairs · {scan.asked} checked by Jev · {scan.queued} queued · {scan.rejected}{" "}
            not duplicates
            {scan.remaining > 0 ? ` · ${scan.remaining} left, scan again to continue` : ""}
            {scan.failures.length > 0 ? ` · Jev failed ${scan.failures.length}× (${scan.failures.join(", ")})` : ""}
          </p>
        )}

        {pending.length === 0 ? (
          jevActive && <p className="text-sm text-muted-foreground">No pairs waiting for review.</p>
        ) : (
          <div className="max-h-[32rem] overflow-y-auto space-y-3">
            {pending.map((pair) => (
              <div key={pair.id} className="p-3 rounded border border-border space-y-2">
                <div className="flex items-center gap-2 text-xs">
                  <Badge variant="secondary">
                    {pair.source === "isrc" ? "Same ISRC" : `Jev: ${Math.round(pair.pSame * 100)}% same recording`}
                  </Badge>
                  {pair.versionVerdict && pair.source !== "isrc" && (
                    <span className="text-muted-foreground">versions: {pair.versionVerdict.replace("_", " ")}</span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    disabled={busyId === pair.id}
                    onClick={() => decide(pair, "keep")}
                  >
                    {busyId === pair.id ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5 mr-1" />
                    )}
                    Keep both
                  </Button>
                </div>
                <div className="flex flex-col md:flex-row gap-2">
                  <TrackSide t={pair.a} busy={busyId === pair.id} onRemove={() => decide(pair, "remove", pair.a)} />
                  <TrackSide t={pair.b} busy={busyId === pair.id} onRemove={() => decide(pair, "remove", pair.b)} />
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
