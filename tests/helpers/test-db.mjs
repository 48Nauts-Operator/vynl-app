// Stand-in for src/lib/db/index.ts in node tests: the same Drizzle API over a
// node:sqlite in-memory database (better-sqlite3's native build does not load
// under the local Node). The schema is the real one: every CREATE TABLE /
// CREATE INDEX / ALTER TABLE literal in src/lib/db/index.ts is replayed.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "../../src/lib/db/schema.ts";

export const raw = new DatabaseSync(":memory:");
raw.exec("PRAGMA foreign_keys = ON");

const indexSource = fs.readFileSync(new URL("../../src/lib/db/index.ts", import.meta.url), "utf8");
for (const [, stmt] of indexSource.matchAll(/sqlite\.(?:exec|prepare)\(`([^`]*)`\)/g)) {
  if (stmt.includes("${") || !/\b(CREATE TABLE|CREATE INDEX|ALTER TABLE)\b/.test(stmt)) continue;
  try {
    raw.exec(stmt);
  } catch {
    // duplicate ALTERs, as in index.ts
  }
}

// better-sqlite3's statement API on top of node:sqlite, as far as Drizzle uses it.
const client = {
  prepare(query) {
    const objects = raw.prepare(query);
    const arrays = raw.prepare(query);
    arrays.setReturnArrays(true);
    const stmt = {
      run: (...p) => objects.run(...p),
      all: (...p) => objects.all(...p),
      get: (...p) => objects.get(...p),
      raw: () => ({ all: (...p) => arrays.all(...p), get: (...p) => arrays.get(...p) }),
    };
    return stmt;
  },
  exec: (q) => raw.exec(q),
};

export const db = drizzle(client, { schema });
export { schema };
