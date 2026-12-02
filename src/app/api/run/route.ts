import { NextResponse } from "next/server";
import { runPipeline } from "@/lib/pipeline";
import type { Assumptions, BomLine } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_LINES = 40; // protects the free API quotas

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const raw: unknown[] = Array.isArray(body.lines) ? body.lines : [];
    const lines: BomLine[] = raw
      .map((r, i) => {
        const x = r as Record<string, unknown>;
        return {
          id: `L${i + 1}`,
          mpn: String(x.mpn || "").trim(),
          manufacturer: x.manufacturer ? String(x.manufacturer) : undefined,
          description: x.description ? String(x.description) : undefined,
          qty: Math.floor(Number(x.qty)),
          critical: Boolean(x.critical),
        };
      })
      .filter((l) => l.mpn && Number.isFinite(l.qty) && l.qty > 0);
    if (!lines.length) return NextResponse.json({ error: "No valid BOM lines (need MPN and a positive quantity)." }, { status: 400 });
    if (lines.length > MAX_LINES) return NextResponse.json({ error: `Max ${MAX_LINES} lines per run in this demo (API quota).` }, { status: 400 });
    const a = body.assumptions || {};
    const assumptions: Assumptions = {
      currency: String(a.currency || "USD").toUpperCase(),
      freightPerOrder: Math.max(0, Number(a.freightPerOrder ?? 20)),
      stockoutCostPerDay: Math.max(0, Number(a.stockoutCostPerDay ?? 5)),
      fxToDisplay: { ...(a.fxToDisplay || {}), [String(a.currency || "USD").toUpperCase()]: 1 },
      maxOfferAgeMinutes: Math.max(1, Number(a.maxOfferAgeMinutes ?? 30)),
    };
    const result = await runPipeline(lines, assumptions, Boolean(body.forceSample));
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
