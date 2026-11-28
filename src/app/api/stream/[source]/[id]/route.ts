import { NextRequest, NextResponse } from "next/server";
import { openAudioStream } from "@/lib/acquisition";
import { parseStreamParams } from "@/lib/external-source";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ source: string; id: string }> }) {
  const { source, id } = await params;
  const parsed = parseStreamParams(source, id);
  if (!parsed) return NextResponse.json({ error: "Invalid stream" }, { status: 400 });
  const stream = openAudioStream(parsed.source, parsed.id, request.signal);
  if (!stream) return NextResponse.json({ error: "Too many streams" }, { status: 503 });
  return new Response(stream, {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Accept-Ranges": "none" },
  });
}
