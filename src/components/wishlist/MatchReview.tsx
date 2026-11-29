"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Check, Loader2, Sparkles, X } from "lucide-react";

interface ReviewItem {
  id: number;
  wishlistId: number;
  score: number;
  reason: string | null;
  wishTitle: string | null;
  wishArtist: string | null;
  wishAlbum: string | null;
  trackTitle: string;
  trackArtist: string;
  trackAlbum: string;
}

interface VerifyStatus {
  running: boolean;
  queued: number;
  done: number;
  lastError: string | null;
}

/**
 * VYNL-14: matches Jev was unsure about. Accept completes the wish item;
 * reject keeps it pending and stops Jev proposing that track again.
 * Renders nothing when there is nothing to review and no check is running.
 */
export function MatchReview({ onAccepted }: { onAccepted: (wishlistId: number) => void }) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [verify, setVerify] = useState<VerifyStatus | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/wishlist/review");
      const data = await res.json();
      setItems(data.items || []);
      setVerify(data.verify || null);
    } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  // While Jev is checking in the background, refresh every 5 s.
  useEffect(() => {
    if (!verify?.running) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [verify?.running, load]);

  const decide = async (item: ReviewItem, action: "accept" | "reject") => {
    setBusy(item.id);
    try {
      const res = await fetch("/api/wishlist/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action }),
      });
      if (res.ok) {
        setItems((prev) => prev.filter((i) => i.id !== item.id));
        if (action === "accept") onAccepted(item.wishlistId);
      }
    } catch {}
    setBusy(null);
  };

  if (items.length === 0 && !verify?.running) return null;

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">Possible matches to review</span>
          <Badge variant="secondary" className="text-xs">{items.length}</Badge>
          {verify?.running && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Jev is checking {verify.done}/{verify.queued}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Jev found a local track that may be the wanted recording but was not sure enough to mark it as owned.
        </p>
        <div className="max-h-72 overflow-y-auto divide-y divide-border/50">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-3 py-2 text-sm">
              <div className="flex-1 min-w-0 grid grid-cols-2 gap-3">
                <div className="min-w-0">
                  <p className="text-[10px] uppercase text-muted-foreground">Wanted</p>
                  <p className="font-medium truncate">{item.wishTitle || "Unknown"}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {item.wishArtist || "Unknown"}{item.wishAlbum ? ` · ${item.wishAlbum}` : ""}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] uppercase text-muted-foreground">In your library</p>
                  <p className="font-medium truncate">{item.trackTitle}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {item.trackArtist}{item.trackAlbum ? ` · ${item.trackAlbum}` : ""}
                  </p>
                </div>
              </div>
              <div className="w-48 shrink-0 hidden md:block">
                <p className="text-xs text-muted-foreground line-clamp-2" title={item.reason || ""}>{item.reason}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-green-400 hover:text-green-300"
                  title="Same recording: mark wish as owned"
                  disabled={busy === item.id}
                  onClick={() => decide(item, "accept")}
                >
                  <Check className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  title="Not the same recording: keep wish pending"
                  disabled={busy === item.id}
                  onClick={() => decide(item, "reject")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
