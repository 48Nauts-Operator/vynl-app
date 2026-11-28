"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

type Album = { title: string; foreignAlbumId: string; artistName?: string; releaseDate?: string; images?: { coverType: string; remoteUrl?: string; url?: string }[] };
type Job = { id: string; title: string; artist?: string; status: string; phase: string; progress: number; message?: string; error?: string };

export default function AcquirePage() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Album[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const poll = useCallback(async () => {
    const response = await fetch("/api/acquisition/jobs", { cache: "no-store" });
    if (response.ok) setJobs((await response.json()).jobs || []);
  }, []);
  useEffect(() => {
    void poll();
    const timer = setInterval(() => void poll(), 2500);
    return () => clearInterval(timer);
  }, [poll]);

  async function search() {
    if (query.trim().length < 2) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/acquisition/search?type=album&q=${encodeURIComponent(query.trim())}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Search failed");
      setResults(data.results || []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Search failed"); }
    finally { setBusy(false); }
  }

  async function acquire(item: Album) {
    setError("");
    const response = await fetch("/api/acquisition/albums", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ foreignAlbumId: item.foreignAlbumId }),
    });
    const data = await response.json();
    if (!response.ok) setError(data.error || "Request failed");
    else setError("Album requested from Lidarr. Only this album was monitored and searched.");
  }

  return <div className="mx-auto max-w-5xl space-y-6 p-6">
    <div><h1 className="text-3xl font-bold">Downloads</h1><p className="text-muted-foreground">Track downloads imported through Beets, and album requests via Lidarr. Find tracks on the Search page.</p></div>
    <Tabs defaultValue="downloads">
      <TabsList className="mb-6">
        <TabsTrigger value="downloads">Downloads</TabsTrigger>
        <TabsTrigger value="albums">Albums</TabsTrigger>
      </TabsList>
      <TabsContent value="downloads" className="space-y-3">
        {jobs.length === 0 ? <p className="text-sm text-muted-foreground">No track acquisitions yet.</p> : jobs.map((job) => <div key={job.id} className="rounded-lg border p-3">
          <div className="flex justify-between gap-3"><span className="font-medium">{job.title}</span><span className="text-sm capitalize">{job.status}</span></div>
          <Progress className="my-2" value={job.progress} />
          <p className={job.error ? "text-sm text-red-400" : "text-sm text-muted-foreground"}>{job.error || job.message || job.phase}</p>
        </div>)}
      </TabsContent>
      <TabsContent value="albums" className="space-y-6">
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-64 flex-1" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void search(); }} placeholder="Album or artist" />
          <Button onClick={() => void search()} disabled={busy || query.trim().length < 2}>{busy ? <Loader2 className="animate-spin" /> : <Search />} Search</Button>
        </div>
        {error && <p className={error.startsWith("Album requested") ? "text-green-400" : "text-red-400"}>{error}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {results.map((item) => <div key={item.foreignAlbumId} className="flex items-center gap-3 rounded-lg border p-3">
            <div className="min-w-0 flex-1"><p className="truncate font-medium">{item.title}</p><p className="truncate text-sm text-muted-foreground">{item.artistName || "Unknown artist"}{item.releaseDate ? ` · ${item.releaseDate.slice(0, 4)}` : ""}</p></div>
            <Button size="sm" onClick={() => void acquire(item)}><Download className="mr-1 h-4 w-4" />Request</Button>
          </div>)}
        </div>
      </TabsContent>
    </Tabs>
  </div>;
}
