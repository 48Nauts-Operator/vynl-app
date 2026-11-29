import path from "path";

/** Audio extensions the batch import treats as tracks. */
export const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".flac", ".wav", ".ogg", ".aac", ".wma"]);

export function isAudioFile(name: string): boolean {
  return AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase());
}

/** True when `p` is `root` itself or inside it (both already resolved). */
export function isInside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Read-only source roots from IMPORT_SOURCES ("a,b"). */
export function parseSources(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => path.resolve(s));
}

/** `name`, or `name (2)`, `name (3)`… — the first one `taken` says is free. */
export function uniqueName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name} (${i})`;
    if (!taken(candidate)) return candidate;
  }
}

export type BeetsLogStatus = "skip" | "asis" | "duplicate-skip" | "duplicate-keep" | "duplicate-replace";
const LOG_STATUSES: BeetsLogStatus[] = ["duplicate-replace", "duplicate-keep", "duplicate-skip", "asis", "skip"];

/**
 * Parse a `beet import -l` log. Each line is "<status> <path>[; <path>…]".
 * Returns path → last status seen (a later run overrides an earlier one).
 */
export function parseImportLog(text: string): Map<string, BeetsLogStatus> {
  const out = new Map<string, BeetsLogStatus>();
  for (const line of text.split("\n")) {
    const status = LOG_STATUSES.find((s) => line.startsWith(`${s} `));
    if (!status) continue;
    for (const p of line.slice(status.length + 1).split("; ")) {
      if (p.trim()) out.set(p.trim(), status);
    }
  }
  return out;
}

export type FileOutcome = "imported" | "duplicate" | "no-match" | "not-imported";

/**
 * Outcome of one audio file after Beets ran on its folder. Beets moves what it
 * imports, so a file that is gone was imported. For a file still there, the
 * log names the file or its folder with the reason.
 */
export function fileOutcome(filePath: string, stillThere: boolean, log: Map<string, BeetsLogStatus>): FileOutcome {
  if (!stillThere) return "imported";
  const status = log.get(filePath) ?? log.get(path.dirname(filePath));
  // Any duplicate status: without an answer to its prompt, Beets logs
  // "duplicate-keep" yet leaves the file where it is.
  if (status?.startsWith("duplicate")) return "duplicate";
  if (status === "skip") return "no-match";
  return "not-imported";
}
