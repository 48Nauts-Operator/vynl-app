import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { importRoots } from "@/lib/import-roots";
import { isAudioFile, isInside } from "@/lib/import-paths";

export const dynamic = "force-dynamic";

function countAudio(dir: string): number {
  try {
    return fs.readdirSync(dir).filter(isAudioFile).length;
  } catch {
    return 0;
  }
}

/**
 * GET /api/library/browse?path=<dir>
 * Lists sub-folders (with direct audio-file counts) of a folder inside one of
 * the import roots. Without `path` it lists the roots themselves.
 */
export async function GET(request: NextRequest) {
  const roots = importRoots();
  const requested = request.nextUrl.searchParams.get("path");

  if (!requested) {
    return NextResponse.json({
      path: null,
      parent: null,
      dirs: roots.map((r) => ({ name: r.label, path: r.path, audioFiles: countAudio(r.path), readOnly: r.readOnly })),
      audioFiles: 0,
    });
  }

  let real: string;
  try {
    real = fs.realpathSync(requested);
  } catch {
    return NextResponse.json({ error: "Folder not found" }, { status: 404 });
  }
  const root = roots.find((r) => isInside(real, r.path));
  if (!root) {
    return NextResponse.json({ error: "Folder is outside the import folders" }, { status: 403 });
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(real, { withFileTypes: true });
  } catch (err) {
    return NextResponse.json({ error: `Can't read folder: ${(err as Error).message}` }, { status: 500 });
  }

  // ponytail: one readdir per sub-folder for the counts; fine for hundreds of folders, page it if a root grows to tens of thousands
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => {
      const p = path.join(real, e.name);
      return { name: e.name, path: p, audioFiles: countAudio(p), readOnly: root.readOnly };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return NextResponse.json({
    path: real,
    parent: real === root.path ? null : path.dirname(real),
    root: root.path,
    readOnly: root.readOnly,
    dirs,
    audioFiles: entries.filter((e) => e.isFile() && isAudioFile(e.name)).length,
  });
}
