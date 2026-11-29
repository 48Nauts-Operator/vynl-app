"use client";

import React, { useEffect, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { suggestMetadata } from "@/lib/acquisition-client";

/**
 * VYNL-15: confirm or edit artist and title before a web track is downloaded.
 * Starts with the upload's own title and channel; when Jev is on, its cleaned
 * suggestion replaces them unless the user has already typed.
 */
export function DownloadMetadataForm({
  title,
  artist,
  onConfirm,
  onCancel,
}: {
  title: string;
  artist: string;
  onConfirm: (meta: { title: string; artist: string }) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState({ title, artist });
  const [suggested, setSuggested] = useState(false);
  const [checking, setChecking] = useState(true);
  const touched = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    suggestMetadata({ title, artist }, controller.signal).then((s) => {
      if (controller.signal.aborted) return;
      setChecking(false);
      if (s?.changed && !touched.current) {
        setValues({ title: s.title, artist: s.artist });
        setSuggested(true);
      }
    });
    return () => controller.abort();
  }, [title, artist]);

  const edit = (field: "title" | "artist") => (e: React.ChangeEvent<HTMLInputElement>) => {
    touched.current = true;
    setValues((v) => ({ ...v, [field]: e.target.value }));
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (values.title.trim()) onConfirm({ title: values.title.trim(), artist: values.artist.trim() });
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
      className="mx-2 mb-2 rounded-lg border border-border bg-card p-3"
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted-foreground">
          Artist
          <Input value={values.artist} onChange={edit("artist")} className="mt-1 h-8" autoFocus />
        </label>
        <label className="text-xs text-muted-foreground">
          Title
          <Input value={values.title} onChange={edit("title")} className="mt-1 h-8" />
        </label>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {checking ? (
            <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Checking artist and title</span>
          ) : suggested ? (
            <>
              Jev cleaned artist and title.{" "}
              <button
                type="button"
                onClick={() => { setValues({ title, artist }); setSuggested(false); }}
                className="font-semibold text-primary hover:underline"
              >
                Use original
              </button>
            </>
          ) : null}
        </p>
        <button type="button" onClick={onCancel} className="rounded-md px-3 py-1 text-sm hover:bg-secondary">
          Cancel
        </button>
        <button
          type="submit"
          disabled={!values.title.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-sm font-medium text-primary-foreground hover:bg-primary/85 disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" /> Download
        </button>
      </div>
    </form>
  );
}
