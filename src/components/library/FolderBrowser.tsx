"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Folder, HardDrive, Loader2, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface BrowseDir {
  name: string;
  path: string;
  audioFiles: number;
  readOnly: boolean;
}

interface BrowseResponse {
  path: string | null;
  parent: string | null;
  readOnly?: boolean;
  dirs: BrowseDir[];
  audioFiles: number;
  error?: string;
}

/** Picks a folder on the server, limited to the import folder and the external drives. */
export function FolderBrowser({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (path: string) => void;
}) {
  const [current, setCurrent] = useState<string | null>(null);
  const [data, setData] = useState<BrowseResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`/api/library/browse${current ? `?path=${encodeURIComponent(current)}` : ""}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((d: BrowseResponse) => setData(d))
      .catch((err) => {
        if (err.name !== "AbortError") setData({ path: current, parent: null, dirs: [], audioFiles: 0, error: String(err) });
      })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [open, current]);

  const atRoots = current === null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Choose a folder</DialogTitle>
          <DialogDescription>
            Folders on an external drive are copied into the import folder first. The originals stay where they are.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 text-sm min-w-0">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 shrink-0"
            disabled={atRoots}
            onClick={() => setCurrent(data?.parent ?? null)}
          >
            <ArrowUp className="h-3.5 w-3.5 mr-1" />
            Up
          </Button>
          <span className="font-mono text-xs text-muted-foreground truncate" title={current ?? ""}>
            {current ?? "Import folders"}
          </span>
        </div>

        <div className="h-80 overflow-y-auto rounded-md border border-border">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Loading…
            </div>
          ) : data?.error ? (
            <p className="p-4 text-sm text-red-400">{data.error}</p>
          ) : data && data.dirs.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {atRoots
                ? "No import folders are configured on the server (IMPORT_INBOX, IMPORT_SOURCES)."
                : "No sub-folders here."}
            </p>
          ) : (
            <ul>
              {data?.dirs.map((d) => (
                <li key={d.path}>
                  <button
                    type="button"
                    onClick={() => setCurrent(d.path)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-secondary/50 focus-visible:bg-secondary/50 focus-visible:outline-none"
                  >
                    {atRoots ? (
                      <HardDrive className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">{d.name}</span>
                    {atRoots && d.readOnly && (
                      <span className="text-[10px] uppercase tracking-wide text-muted-foreground shrink-0">read-only</span>
                    )}
                    {d.audioFiles > 0 && (
                      <span className="ml-auto text-xs text-muted-foreground shrink-0">{d.audioFiles} audio</span>
                    )}
                    <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground ${d.audioFiles > 0 ? "" : "ml-auto"}`} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {current && data ? `${data.audioFiles} audio files directly in this folder` : "Pick a folder to import"}
          </span>
          <Button
            disabled={!current}
            onClick={() => {
              if (current) onSelect(current);
              onOpenChange(false);
            }}
          >
            Use this folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
