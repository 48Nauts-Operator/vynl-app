import { NextResponse } from "next/server";
import { askJev, jevStatus, noul } from "@/lib/jev";

export const dynamic = "force-dynamic";

/** GET /api/settings/jev — whether Jev is switched on, has a key, and is active. */
export async function GET() {
  return NextResponse.json(jevStatus());
}

/** POST /api/settings/jev — send one tiny question to check the key and connection. */
export async function POST() {
  const result = await askJev(
    { genre: "Soundtrack", query: "film music" },
    { fits: noul("Does the genre `genre` fit someone searching for `query`?") },
    { force: true, timeoutMs: 8000 }
  );
  if (!result.ok) {
    const message: Record<string, string> = {
      no_key: "No TypeSafe API key saved.",
      http: result.status === 401 || result.status === 403 ? "TypeSafe rejected the API key." : `TypeSafe answered with HTTP ${result.status}.`,
      timeout: "TypeSafe didn't answer within 8 seconds.",
      transport: "Couldn't reach api.typesafe.ai from the server.",
      invalid_response: "TypeSafe sent an answer Vynl couldn't read.",
      disabled: "Jev is switched off.",
    };
    return NextResponse.json({ ok: false, reason: result.reason, message: message[result.reason], latencyMs: result.latencyMs });
  }
  const a = result.answers.fits;
  return NextResponse.json({
    ok: true,
    model: result.model,
    latencyMs: result.latencyMs,
    sample: a.type === "noul" ? `"Soundtrack" fits "film music": ${Math.round(a.noul * 100)}%` : null,
  });
}
