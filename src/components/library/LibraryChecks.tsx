"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, ImageIcon, Layers, Loader2, RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface MissingCover { album: string; albumArtist: string; trackCount: number }
interface Part { album: string; albumArtist: string; trackCount: number; discs: number[]; isCompilation: boolean; year: number | null }
interface Candidate {
  id: string;
  parts: Part[];
  signals: string[];
  nameOptions: string[];
  suggestedArtist: string;
  jev: { probability: number; keepName: string; keepConfidence: number | null } | null;
}

const LIKELY = 0.5;
const SIGNAL_LABEL: Record<string, string> = { "disc-suffix": "Disc / CD in the name", "complementary-discs": "Disc numbers complement" };

/** VYNL-22: Library → Checks. Albums without cover art, and albums split into several groups. */
export function LibraryChecks() {
  return (
    <div className="space-y-4">
      <CoverCheck />
      <SplitCheck />
    </div>
  );
}

async function waitForJob(): Promise<{ status: string; logs: string[] }> {
  for (;;) {
    await new Promise((r) => setTimeout(r, 1500));
    const data = await fetch("/api/library/housekeeping/job?since=0").then((r) => r.json());
    if (data.status !== "running") return { status: data.status, logs: data.logs || [] };
  }
}

function CoverCheck() {
  const [albums, setAlbums] = useState<MissingCover[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetch("/api/library/checks?check=covers").then((r) => r.json());
      setAlbums(data.albums || []);
      setTotal(data.totalAlbums || 0);
    } catch {
      setAlbums([]);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const fetchArt = async (a: MissingCover) => {
    const key = `${a.albumArtist}\u0000${a.album}`;
    setBusy(key);
    try {
      const res = await fetch("/api/library/housekeeping/job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fetch-artwork", album: a.album, albumArtist: a.albumArtist }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setNotes((n) => ({ ...n, [key]: data.error || "Could not start" }));
        return;
      }
      const job = await waitForJob();
      const last = [...job.logs].reverse().find((l) => /✓|⚠|✗/.test(l));
      setNotes((n) => ({ ...n, [key]: last ? last.replace(/^\[[^\]]+\]\s*/, "").trim() : job.status }));
      await load();
    } catch (err) {
      setNotes((n) => ({ ...n, [key]: String(err) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardContent className="p-6 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold mb-1 flex items-center gap-2"><ImageIcon className="h-5 w-5" /> Albums without cover art</h3>
            <p className="text-sm text-muted-foreground">
              No track of the album has a cover, or its cover file is gone. Fetch Artwork (Housekeeping) first extracts art embedded in the files, then searches online.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </Button>
        </div>
        {albums && (
          <p className="text-xs text-muted-foreground">{albums.length} of {total} albums without cover art</p>
        )}
        {albums && albums.length > 0 && (
          <div className="divide-y divide-border rounded-lg border border-border max-h-96 overflow-y-auto">
            {albums.map((a) => {
              const key = `${a.albumArtist}\u0000${a.album}`;
              return (
                <div key={key} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm truncate">{a.album}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {a.albumArtist} · {a.trackCount} tracks{notes[key] ? ` · ${notes[key]}` : ""}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => fetchArt(a)} disabled={busy !== null}>
                    {busy === key ? <Loader2 className="h-4 w-4 animate-spin" /> : "Fetch artwork"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SplitCheck() {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [jev, setJev] = useState<{ active: boolean; note: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetch("/api/library/checks?check=splits").then((r) => r.json());
      if (data.error) throw new Error(data.details || data.error);
      setCandidates(data.candidates || []);
      setJev(data.jev || null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-6 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold mb-1 flex items-center gap-2"><Layers className="h-5 w-5" /> Albums split into several groups</h3>
            <p className="text-sm text-muted-foreground">
              Finds albums whose discs ended up as separate albums (for example Disc 1+2 in one, Disc 3 in another). Jev judges each group when it is on. Nothing changes until you confirm a merge.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : candidates ? <RefreshCw className="h-4 w-4" /> : "Check"}
          </Button>
        </div>
        {error && <p className="text-xs text-red-400">{error}</p>}
        {jev && (
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Brain className="h-3.5 w-3.5" />
            {jev.active ? "Checked by Jev" : "Jev is off: candidates from the code rules only"}
            {jev.note ? ` · ${jev.note}` : ""}
          </p>
        )}
        {candidates && candidates.length === 0 && <p className="text-sm text-muted-foreground">No split albums found.</p>}
        {candidates?.map((c) => <SplitRow key={c.id} c={c} onMerged={load} />)}
      </CardContent>
    </Card>
  );
}

function SplitRow({ c, onMerged }: { c: Candidate; onMerged: () => void }) {
  const artists = [...new Set(c.parts.map((p) => p.albumArtist))];
  const [name, setName] = useState(c.jev?.keepName ?? c.nameOptions[0]);
  const [artist, setArtist] = useState(c.suggestedArtist);
  const [confirming, setConfirming] = useState(false);
  const [merging, setMerging] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const tracks = c.parts.reduce((n, p) => n + p.trackCount, 0);
  const doubted = c.jev !== null && c.jev.probability < LIKELY;

  const merge = async () => {
    setMerging(true);
    try {
      const res = await fetch("/api/library/housekeeping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "merge-split-album",
          album: name,
          primaryArtist: artist,
          parts: c.parts.map((p) => ({ album: p.album, albumArtist: p.albumArtist })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.merged) {
        setResult(data.error || data.details || "Merge failed");
      } else {
        setResult(`Merged ${data.tracksUpdated} tracks, moved ${data.filesMoved} files`);
        setTimeout(onMerged, 1200);
      }
    } catch (err) {
      setResult(String(err));
    } finally {
      setMerging(false);
      setConfirming(false);
    }
  };

  return (
    <div className={`rounded-lg border border-border p-3 space-y-2 ${doubted ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        {c.jev ? (
          <Badge variant={doubted ? "secondary" : "default"} className="text-xs">
            Jev: {Math.round(c.jev.probability * 100)}% one release
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs">not checked by Jev</Badge>
        )}
        {c.signals.map((s) => (
          <Badge key={s} variant="outline" className="text-xs text-muted-foreground">{SIGNAL_LABEL[s] ?? s}</Badge>
        ))}
      </div>
      <ul className="text-sm space-y-0.5">
        {c.parts.map((p) => (
          <li key={`${p.albumArtist}\u0000${p.album}`} className="flex flex-wrap gap-x-2">
            <span className="font-medium">{p.album}</span>
            <span className="text-muted-foreground">
              {p.albumArtist} · {p.trackCount} tracks{p.discs.length ? ` · disc ${p.discs.join(", ")}` : ""}{p.year ? ` · ${p.year}` : ""}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <span>Keep name</span>
          <select value={name} onChange={(e) => setName(e.target.value)} className="rounded-md border border-input bg-background px-2 py-1 text-sm">
            {c.nameOptions.map((n) => <option key={n} value={n}>{n}{c.jev?.keepName === n ? " (Jev)" : ""}</option>)}
          </select>
        </label>
        {artists.length > 1 && (
          <label className="flex items-center gap-1.5 text-muted-foreground">
            <span>Album artist</span>
            <select value={artist} onChange={(e) => setArtist(e.target.value)} className="rounded-md border border-input bg-background px-2 py-1 text-sm">
              {artists.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
        )}
        {!confirming ? (
          <Button size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={merging || doubted} title={doubted ? "Jev says these are different albums" : undefined}>Merge…</Button>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              Merge {tracks} tracks into “{name}” by {artist}? Files move to {artist}/{name}; nothing is deleted.
            </span>
            <Button size="sm" onClick={merge} disabled={merging}>
              {merging ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirm merge"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={merging}>Cancel</Button>
          </>
        )}
      </div>
      {result && <p className="text-xs text-muted-foreground">{result}</p>}
    </div>
  );
}
