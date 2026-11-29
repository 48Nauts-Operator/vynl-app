import React from "react";
import type { WebFlag } from "@/lib/web-flags";

const LABEL: Record<WebFlag, { text: string; hint: string }> = {
  live: { text: "LIVE", hint: "a live recording" },
  cover: { text: "COVER", hint: "a cover version" },
  karaoke: { text: "KARAOKE", hint: "a karaoke or backing track" },
  sped_up: { text: "SPED UP", hint: "a sped-up, slowed or nightcore edit" },
  remix: { text: "REMIX", hint: "a remix or edit" },
};

/** VYNL-15: Jev's live/cover/karaoke/sped-up/remix badges on a web search result. */
export function JevFlags({ flags }: { flags?: WebFlag[] }) {
  if (!flags?.length) return null;
  return (
    <>
      {flags.map((f) => (
        <span
          key={f}
          title={`Jev: probably ${LABEL[f]?.hint ?? f}`}
          className="shrink-0 rounded border border-border px-1 text-[10px] font-semibold text-muted-foreground"
        >
          {LABEL[f]?.text ?? f}
        </span>
      ))}
    </>
  );
}
