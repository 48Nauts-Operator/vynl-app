import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

/**
 * Listening insights from listening_history (read-only).
 * Used by the VynlSpot Analytics page.
 *
 * weekdayHour and daily are in UTC (played_at is stored with datetime('now')).
 * Clients convert weekdayHour to their own time zone; daily is close enough as is.
 */
export async function GET() {
  const topGenres = db.all(sql`
    SELECT t.genre AS name, COUNT(*) AS plays
    FROM listening_history h
    JOIN tracks t ON t.id = h.track_id
    WHERE t.genre IS NOT NULL AND t.genre != ''
    GROUP BY t.genre
    ORDER BY plays DESC
    LIMIT 10
  `);

  const topArtists = db.all(sql`
    SELECT h.track_artist AS name, COUNT(*) AS plays
    FROM listening_history h
    WHERE h.track_artist != ''
    GROUP BY h.track_artist
    ORDER BY plays DESC
    LIMIT 10
  `);

  const decades = db.all(sql`
    SELECT (t.year / 10) * 10 AS decade, COUNT(*) AS plays
    FROM listening_history h
    JOIN tracks t ON t.id = h.track_id
    WHERE t.year > 0
    GROUP BY decade
    ORDER BY decade
  `);

  // weekday: 0 = Sunday … 6 = Saturday (SQLite %w)
  const weekdayHour = db.all(sql`
    SELECT CAST(strftime('%w', h.played_at) AS INTEGER) AS weekday,
           CAST(strftime('%H', h.played_at) AS INTEGER) AS hour,
           COUNT(*) AS plays
    FROM listening_history h
    WHERE h.played_at IS NOT NULL
    GROUP BY weekday, hour
  `);

  const daily = db.all(sql`
    SELECT date(h.played_at) AS day, COUNT(*) AS plays
    FROM listening_history h
    WHERE h.played_at >= datetime('now', '-30 days')
    GROUP BY day
    ORDER BY day
  `);

  return NextResponse.json({ topGenres, topArtists, decades, weekdayHour, daily });
}
