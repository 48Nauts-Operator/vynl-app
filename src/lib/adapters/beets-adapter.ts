import Database from "better-sqlite3";
import { MusicSourceAdapter, ScannedTrack } from "./types";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { parseRemap, scanQuery } from "@/lib/beets-db";

interface BeetsItem {
  id: number;
  title: string;
  artist: string;
  album: string;
  albumartist: string;
  genre: string;
  year: number;
  track: number;
  disc: number;
  comp: number;
  length: number;
  path: Buffer | string;
  format: string;
  bitrate: number;
  samplerate: number;
  artpath: Buffer | string | null;
  isrc: string | null;
}

function decodePath(p: Buffer | string | null): string | null {
  if (!p) return null;
  if (Buffer.isBuffer(p)) return p.toString("utf-8");
  return p;
}

export class BeetsAdapter implements MusicSourceAdapter {
  name = "beets";

  private getDbPath(): string {
    return process.env.BEETS_DB_PATH || path.join(os.homedir(), ".config", "beets", "library.db");
  }

  async *scan(
    libraryPath: string,
    onProgress?: (current: number, total: number) => void
  ): AsyncGenerator<ScannedTrack> {
    const dbPath = this.getDbPath();
    const beetsDb = new Database(dbPath);

    try {
      const countRow = beetsDb.prepare("SELECT COUNT(*) as count FROM items").get() as { count: number };
      const total = countRow.count;

      const cols = (table: string) => (beetsDb.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
      const query = scanQuery(cols("items"), cols("albums"));

      const rows = beetsDb.prepare(query).iterate() as IterableIterator<BeetsItem>;

      // Pre-load music-metadata for embedded art fallback
      const mm = await import("music-metadata");
      const albumCoverCache = new Map<string, { data: Buffer; format: string } | null>();

      // Remap paths if BEETS_PATH_REMAP is set
      // Supports multiple rules separated by ";": "/Volumes/Music::/music;/Volumes/Music-1::/music"
      const remapRules = parseRemap(process.env.BEETS_PATH_REMAP);

      let current = 0;
      for (const row of rows) {
        current++;
        if (onProgress) onProgress(current, total);

        let filePath = decodePath(row.path);
        if (!filePath) continue;

        for (const rule of remapRules) {
          if (filePath.startsWith(rule.from + "/") && !filePath.startsWith(rule.to + "/")) {
            filePath = rule.to + filePath.slice(rule.from.length);
            break;
          }
        }

        // Beets 2.x stores paths inside its music directory relative to it.
        // ponytail: assumes MUSIC_LIBRARY_PATH == beets `directory` (true in our compose files)
        if (!path.isAbsolute(filePath)) filePath = path.join(libraryPath, filePath);

        // Check the file actually exists
        try {
          fs.accessSync(filePath);
        } catch {
          continue;
        }

        const stat = fs.statSync(filePath);
        const ext = path.extname(filePath).toLowerCase().replace(".", "");

        // Read cover art: try artpath first, fall back to embedded art
        let coverData: { data: Buffer; format: string } | undefined;
        let artPath = decodePath(row.artpath);
        for (const rule of remapRules) {
          if (artPath && artPath.startsWith(rule.from + "/") && !artPath.startsWith(rule.to + "/")) {
            artPath = rule.to + artPath.slice(rule.from.length);
            break;
          }
        }
        if (artPath && !path.isAbsolute(artPath)) artPath = path.join(libraryPath, artPath);
        if (artPath) {
          try {
            const artBuffer = fs.readFileSync(artPath);
            const artExt = path.extname(artPath).toLowerCase();
            const fmt = artExt === ".png" ? "png" : "jpeg";
            coverData = { data: artBuffer, format: fmt };
          } catch {
            // Art file missing, try embedded
          }
        }
        if (!coverData) {
          const albumKey = `${row.albumartist}|||${row.album}`;
          if (albumCoverCache.has(albumKey)) {
            coverData = albumCoverCache.get(albumKey) || undefined;
          } else {
            try {
              const metadata = await mm.parseFile(filePath);
              if (metadata.common.picture && metadata.common.picture.length > 0) {
                const pic = metadata.common.picture[0];
                coverData = {
                  data: Buffer.from(pic.data),
                  format: pic.format.replace("image/", ""),
                };
              }
            } catch {
              // No embedded art either
            }
            albumCoverCache.set(albumKey, coverData || null);
          }
        }

        // If beets flagged as compilation, set albumArtist to "Various Artists"
        const albumArtist = row.comp
          ? "Various Artists"
          : (row.albumartist || undefined);
        const isCompilation = Boolean(row.comp);

        yield {
          title: row.title || path.basename(filePath, path.extname(filePath)),
          artist: row.artist || "Unknown Artist",
          album: row.album || "Unknown Album",
          albumArtist,
          isCompilation,
          // Beets joins multi-valued fields with "\␀"
          genre: row.genre?.split("\\␀").join(", ") || undefined,
          year: row.year || undefined,
          trackNumber: row.track || undefined,
          discNumber: row.disc || undefined,
          duration: row.length || 0,
          filePath,
          fileSize: stat.size,
          format: row.format?.toUpperCase() || ext.toUpperCase(),
          bitrate: row.bitrate || undefined,
          sampleRate: row.samplerate || undefined,
          isrc: row.isrc || undefined,
          coverData,
        };
      }
    } finally {
      beetsDb.close();
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      const dbPath = this.getDbPath();
      fs.accessSync(dbPath);
      return true;
    } catch {
      return false;
    }
  }
}
