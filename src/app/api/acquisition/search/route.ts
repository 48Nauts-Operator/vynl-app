import { NextRequest, NextResponse } from "next/server";
import { searchExternalTracks } from "@/lib/acquisition";
import { getLidarrConfig, searchAlbums } from "@/lib/lidarr";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q")?.trim() || "";
  const type = request.nextUrl.searchParams.get("type") || "track";
  if (query.length < 2) return NextResponse.json({ error: "q must contain at least 2 characters" }, { status: 400 });
  try {
    if (type === "album") {
      const config = await getLidarrConfig();
      if (!config) return NextResponse.json({ error: "Lidarr is not configured in Settings" }, { status: 400 });
      return NextResponse.json({ type, results: await searchAlbums(config.url, config.apiKey, query) });
    }
    if (type !== "track") return NextResponse.json({ error: "type must be track or album" }, { status: 400 });
    return NextResponse.json({ type, results: await searchExternalTracks(query) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Search failed" }, { status: 502 });
  }
}
