// Module resolve hook (module.registerHooks) for node tests that load db-backed src modules:
// "@/lib/db" becomes the node:sqlite test database (tests/helpers/test-db.mjs),
// every other "@/..." resolves to src/<path>.ts (or <path>/index.ts).
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = new URL("../../src/", import.meta.url);
const testDb = new URL("./test-db.mjs", import.meta.url).href;

export function resolve(specifier, context, next) {
  if (specifier === "@/lib/db") return { url: testDb, shortCircuit: true };
  if (specifier.startsWith("@/")) {
    const rel = specifier.slice(2);
    for (const candidate of [`${rel}.ts`, `${rel}.tsx`, `${rel}/index.ts`, rel]) {
      const url = new URL(candidate, src);
      if (fs.existsSync(fileURLToPath(url)) && fs.statSync(fileURLToPath(url)).isFile()) {
        return { url: pathToFileURL(fileURLToPath(url)).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
}
