import fs from "fs";
import path from "path";
import { parseSources } from "./import-paths";

export interface ImportRoot {
  path: string;
  label: string;
  /** Read-only source (external drive): folders are copied into the inbox before import. */
  readOnly: boolean;
}

// Folders a batch import is copying or importing. The folder watcher skips them,
// so two Beets runs never work on the same files. On globalThis to survive dev HMR.
const g = globalThis as unknown as { __vynlImportClaims?: Set<string> };
const claims = (g.__vynlImportClaims ??= new Set<string>());

export function claimFolder(p: string): void {
  claims.add(path.resolve(p));
}
export function releaseFolder(p: string): void {
  claims.delete(path.resolve(p));
}
/** True when `p` is a claimed folder or inside one. */
export function isFolderClaimed(p: string): boolean {
  const r = path.resolve(p);
  for (const c of claims) if (r === c || r.startsWith(c + path.sep)) return true;
  return false;
}

/** The import folder Beets imports from. */
export function importInbox(): string {
  return path.resolve(process.env.IMPORT_INBOX || "/music/import");
}

/** Browse roots that exist: the import folder first, then the read-only sources. */
export function importRoots(): ImportRoot[] {
  const roots: ImportRoot[] = [
    { path: importInbox(), label: "Import folder", readOnly: false },
    ...parseSources(process.env.IMPORT_SOURCES).map((p) => ({ path: p, label: p, readOnly: true })),
  ];
  return roots.flatMap((r) => {
    try {
      return [{ ...r, path: fs.realpathSync(r.path) }];
    } catch {
      return [];
    }
  });
}
