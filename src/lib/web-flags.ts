import { noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";

/**
 * VYNL-15: yes/no flags for YouTube/SoundCloud search results, shown as
 * badges on /search. One request for all results. Pure: no db, no Next.
 */

export const WEB_FLAGS = ["live", "cover", "karaoke", "sped_up", "remix"] as const;
export type WebFlag = (typeof WEB_FLAGS)[number];

const FLAG_QUESTION: Record<WebFlag, string> = {
  live: "a live performance recording (concert, festival or live session) rather than the studio recording",
  cover: "a cover version, performed by someone other than the song's original artist",
  karaoke: "a karaoke, instrumental or backing track made to sing along to",
  sped_up: "a sped-up, slowed, nightcore or pitch-shifted edit of the song",
  remix: "a remix, bootleg, mashup or edit made by another producer rather than the original mix",
};

export interface WebItem {
  title: string;
  channel: string | null;
  duration: number | null;
}

/** State r0..rN, one Noul per result and flag, ids like "r3_cover". */
export function flagQuestions(items: WebItem[]) {
  const state = {
    results: Object.fromEntries(
      items.map((t, i) => [`r${i}`, { title: t.title, channel: t.channel ?? "", duration_seconds: t.duration ?? null }])
    ),
  };
  const questions: Record<string, JevQuestion> = {};
  items.forEach((_, i) => {
    for (const f of WEB_FLAGS) {
      questions[`r${i}_${f}`] = noul(
        `Judging from the title \`results.r${i}.title\` and the channel \`results.r${i}.channel\`, is this YouTube or SoundCloud upload ${FLAG_QUESTION[f]}?`
      );
    }
  });
  return { state, questions };
}

/**
 * Flags per result, in item order. Missing answers count as no.
 * ponytail: fixed 0.7 cut-off; a badge is only a hint, tune on real searches
 */
export function pickFlags(answers: Record<string, JevAnswer>, count: number, threshold = 0.7): WebFlag[][] {
  return Array.from({ length: count }, (_, i) =>
    WEB_FLAGS.filter((f) => {
      const a = answers[`r${i}_${f}`];
      return a?.type === "noul" && a.noul >= threshold;
    })
  );
}
