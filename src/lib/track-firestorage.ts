/**
 * Remove one library track through FireStorage (RULE #1, VYNL-9).
 *
 * The file is copied into FireStorage before the original is removed, and the
 * tracks row is snapshotted together with every row that references it
 * (playlist entries, ratings, lyrics, audio features, play history), so a
 * restore puts the file and the rows back exactly as they were.
 */
import fs from "fs";
import { db } from "@/lib/db";
import { tracks } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { deleteService, type MoveToFireStorageInput, type MoveToFireStorageResult, type OriginAction } from "@/lib/delete-service";

type DbRow = NonNullable<MoveToFireStorageInput["dbRows"]>[number];

/** Columns in other tables that point at tracks.id, read from the live schema. */
function trackReferences(): { table: string; column: string }[] {
  return db.all(sql`
    SELECT m.name AS "table", p."from" AS "column"
    FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) p
    WHERE m.type = 'table' AND p."table" = 'tracks'
  `) as { table: string; column: string }[];
}

/** The tracks row first (restore inserts in order), then its dependent rows. */
export function snapshotTrackRows(trackId: number): DbRow[] {
  const row = db.all(sql`SELECT * FROM tracks WHERE id = ${trackId}`)[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error(`track ${trackId} not found`);
  const out: DbRow[] = [
    {
      table: "tracks",
      rowId: trackId,
      snapshot: { ...row },
      // Cascades and SET NULLs on the dependent rows snapshotted below.
      deleteFn: () => {
        db.delete(tracks).where(eq(tracks.id, trackId)).run();
      },
    },
  ];
  for (const ref of trackReferences()) {
    const deps = db.all(
      sql`SELECT * FROM ${sql.identifier(ref.table)} WHERE ${sql.identifier(ref.column)} = ${trackId}`
    ) as Record<string, unknown>[];
    for (const dep of deps) {
      out.push({
        table: ref.table,
        rowId: (dep.id as number | undefined) ?? `${ref.column}=${trackId}`,
        snapshot: { ...dep },
        deleteFn: () => {}, // removed or nulled by the tracks delete
      });
    }
  }
  return out;
}

/**
 * Move a track's file (when it still exists) and its rows into FireStorage.
 * Throws when the copy fails; the live file and rows are then untouched.
 */
export function moveTrackToFireStorage(input: {
  trackId: number;
  filePath: string;
  action: OriginAction;
  description: string;
  metadata?: Record<string, unknown>;
}): MoveToFireStorageResult {
  const fileExists = !!input.filePath && fs.existsSync(input.filePath);
  return deleteService.moveToFireStorage({
    action: input.action,
    description: input.description,
    files: fileExists ? [input.filePath] : [],
    dbRows: snapshotTrackRows(input.trackId),
    metadata: { ...(input.metadata || {}), trackId: input.trackId, filePath: input.filePath, fileMissing: !fileExists },
  });
}
