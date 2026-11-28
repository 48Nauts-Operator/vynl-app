"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ExternalRow, LocalRow, RadioRow, type SearchResult } from "@/components/search/ResultRows";

type Filter = "all" | "local" | "youtube" | "soundcloud" | "radio";

const CHIPS: { key: Filter; label: string; dot: string }[] = [
  { key: "all", label: "All", dot: "" },
  { key: "local", label: "Library", dot: "bg-primary" },
  { key: "youtube", label: "YouTube", dot: "bg-red-500" },
  { key: "soundcloud", label: "SoundCloud", dot: "bg-orange-500" },
  { key: "radio", label: "Radio", dot: "bg-accent" },
];

function GroupLabel({ dot, children }: { dot: string; children: React.ReactNode }) {
  return (
    <div className="mb-2 mt-4 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
      <span className={cn("h-2 w-2 rounded-full", dot)} />
      {children}
    </div>
  );
}

export default function SearchPage() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [showAll, setShowAll] = useState(false);
  const [mappedGenres, setMappedGenres] = useState<string[]>([]);
  const [jevNote, setJevNote] = useState<string | null>(null);
  const reqId = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      reqId.current++;
      setResults([]);
      setSearching(false);
      setError(null);
      return;
    }
    const id = ++reqId.current;
    const controller = new AbortController();
    const t = setTimeout(async () => {
      setSearching(true);
      setError(null);
      try {
        const res = await fetch(`/api/library/search?q=${encodeURIComponent(q)}&sources=local,youtube,soundcloud,radio`, { signal: controller.signal });
        const data = await res.json();
        if (id !== reqId.current) return;
        if (!res.ok) throw new Error(data.error || "Search failed");
        setResults(data.results || []);
        setMappedGenres(data.mappedGenres || []);
        setJevNote(data.jev || null);
        setShowAll(false);
      } catch (e) {
        if (id === reqId.current) setError(e instanceof Error ? e.message : "Search failed");
      } finally {
        if (id === reqId.current) setSearching(false);
      }
    }, 300);
    return () => { clearTimeout(t); controller.abort(); };
  }, [query]);

  const groups = useMemo(
    () => ({
      local: results.filter((r) => r.source === "local"),
      youtube: results.filter((r) => r.source === "youtube"),
      soundcloud: results.filter((r) => r.source === "soundcloud"),
      radio: results.filter((r) => r.source === "radio"),
    }),
    [results]
  );
  const matchedOn = useMemo(() => Array.from(new Set(groups.local.flatMap((r) => r.matchedOn || []))), [groups.local]);

  const show = (f: Exclude<Filter, "all">) => filter === "all" || filter === f;
  const localShown = showAll ? groups.local : groups.local.slice(0, 5);
  const hasLeft = (show("local") && groups.local.length > 0) || (show("radio") && groups.radio.length > 0);
  const hasRight = (show("youtube") && groups.youtube.length > 0) || (show("soundcloud") && groups.soundcloud.length > 0);
  const searched = query.trim().length >= 2 && !searching && !error;

  return (
    <div className="mx-auto max-w-6xl p-6">
      <div className="flex items-center gap-3 rounded-full border border-primary/60 bg-card px-5 py-3 focus-within:border-primary">
        <Search className="h-5 w-5 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Genre, mood, artist or title"
          aria-label="Search"
          className="flex-1 bg-transparent text-2xl font-semibold outline-none placeholder:text-base placeholder:font-normal placeholder:text-muted-foreground"
        />
        {searching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {query && !searching && (
          <button aria-label="Clear" onClick={() => setQuery("")} className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {CHIPS.map((c) => {
          const count = c.key === "all" ? results.length : groups[c.key].length;
          return (
            <button
              key={c.key}
              onClick={() => setFilter(c.key)}
              className={cn(
                "flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors",
                filter === c.key ? "border-transparent bg-foreground text-background" : "border-border bg-card hover:bg-secondary"
              )}
            >
              {c.dot && <span className={cn("h-2 w-2 rounded-full", c.dot)} />}
              {c.label}
              {c.key !== "all" && results.length > 0 && <span className="text-xs text-muted-foreground">{count}</span>}
            </button>
          );
        })}
      </div>

      {error && <p className="mt-6 text-sm text-destructive">{error}</p>}
      {searched && results.length === 0 && <p className="mt-6 text-sm text-muted-foreground">No results for &ldquo;{query.trim()}&rdquo;.</p>}
      {query.trim().length < 2 && <p className="mt-6 text-sm text-muted-foreground">Type at least 2 characters to search your library, YouTube, SoundCloud and radio.</p>}

      {results.length > 0 && (
        <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <section className={cn(!hasLeft && "hidden lg:block")}>
            {show("local") && (
              <>
                <div className="flex items-baseline justify-between">
                  <h2 className="text-xl font-bold">In your library</h2>
                  <span className="text-sm text-muted-foreground">{groups.local.length} tracks</span>
                </div>
                {(mappedGenres.length > 0 || jevNote) && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {mappedGenres.length > 0
                      ? `Jev mapped "${query.trim()}" to your genres: ${mappedGenres.join(", ")}`
                      : jevNote}
                  </p>
                )}
                {matchedOn.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    Matched on
                    {matchedOn.map((m) => (
                      <span key={m} className="rounded bg-primary/20 px-2 py-0.5 text-primary">{m}</span>
                    ))}
                  </div>
                )}
                <div className="mt-3 space-y-1">
                  {groups.local.length === 0 && <p className="text-sm text-muted-foreground">Nothing in your library matches.</p>}
                  {localShown.map((r, i) => <LocalRow key={`l-${r.trackId ?? i}`} r={r} />)}
                  {!showAll && groups.local.length > 5 && (
                    <button onClick={() => setShowAll(true)} className="p-2 text-sm font-semibold text-primary hover:underline">
                      Show all {groups.local.length} library results
                    </button>
                  )}
                </div>
              </>
            )}
            {show("radio") && groups.radio.length > 0 && (
              <>
                <GroupLabel dot="bg-accent">Radio</GroupLabel>
                <div className="space-y-1">
                  {groups.radio.map((r, i) => <RadioRow key={`r-${r.streamUrl ?? i}`} r={r} />)}
                </div>
              </>
            )}
          </section>

          <section className={cn(!hasRight && "hidden lg:block")}>
            {(show("youtube") || show("soundcloud")) && (
              <div className="flex items-baseline justify-between">
                <h2 className="text-xl font-bold">From the web</h2>
                <span className="hidden text-sm text-muted-foreground sm:inline">Stream now, or download into your library</span>
              </div>
            )}
            {show("youtube") && groups.youtube.length > 0 && (
              <>
                <GroupLabel dot="bg-red-500">YouTube</GroupLabel>
                <div className="space-y-1">{groups.youtube.map((r) => <ExternalRow key={`y-${r.externalId}`} r={r} />)}</div>
              </>
            )}
            {show("soundcloud") && groups.soundcloud.length > 0 && (
              <>
                <GroupLabel dot="bg-orange-500">SoundCloud</GroupLabel>
                <div className="space-y-1">{groups.soundcloud.map((r) => <ExternalRow key={`s-${r.externalId}`} r={r} />)}</div>
              </>
            )}
            {!hasRight && (show("youtube") || show("soundcloud")) && <p className="mt-3 text-sm text-muted-foreground">No web results.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
