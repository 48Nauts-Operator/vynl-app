import { NextResponse } from "next/server";
import { getAcquisitionJob } from "@/lib/acquisition";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getAcquisitionJob(id);
  return job ? NextResponse.json({ job }) : NextResponse.json({ error: "Job not found" }, { status: 404 });
}
