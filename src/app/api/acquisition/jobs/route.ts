import { NextRequest, NextResponse } from "next/server";
import { listAcquisitionJobs, startTrackAcquisition } from "@/lib/acquisition";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ jobs: listAcquisitionJobs() });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    return NextResponse.json({ job: startTrackAcquisition(body) }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid acquisition request" }, { status: 400 });
  }
}
