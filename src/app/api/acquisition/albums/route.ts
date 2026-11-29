import { NextRequest, NextResponse } from "next/server";
import { requestAlbum } from "@/lib/lidarr";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const id = String(body.foreignAlbumId || "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "A valid MusicBrainz album id is required" }, { status: 400 });
    return NextResponse.json({ requested: true, ...(await requestAlbum(id)) }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Album request failed" }, { status: 502 });
  }
}
