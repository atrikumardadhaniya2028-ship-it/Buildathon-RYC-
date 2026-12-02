// Live connectivity self-test. Uses ONE Nexar part per 30 minutes at most (cached).
import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { nexarConfigured, nexarLookup } from "@/lib/sources/nexar";
import { findManufacturerDoc, firecrawlConfigured } from "@/lib/sources/firecrawl";
import { claudeExtractDoc } from "@/lib/claude";
import { getCached, putCached } from "@/lib/memory";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  const fc = new URL(req.url).searchParams.get("fc") === "1";
  const out: Record<string, unknown> = { at: new Date().toISOString() };
  const mpn = "STM32F103C8T6";
  if (nexarConfigured()) {
    try {
      const key = "selftest|IN|INR";
      let offers = getCached(key, mpn, 30)?.offers;
      const cached = Boolean(offers);
      if (!offers) {
        offers = (await nexarLookup([mpn], { country: "IN", currency: "INR", authorizedOnly: true }))[mpn] || [];
        putCached(key, mpn, { fetchedAt: new Date().toISOString(), offers });
      }
      out.nexar = {
        ok: true,
        cached,
        mpn,
        offers: offers.length,
        sample: offers.slice(0, 5).map((o) => ({ distributor: o.distributor, stock: o.stock, currency: o.currency, firstBreak: o.priceBreaks[0] ?? null, source: o.source })),
      };
    } catch (e) {
      out.nexar = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  } else out.nexar = { ok: false, error: "not configured" };
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const r = await new Anthropic().messages.create({ model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 5, messages: [{ role: "user", content: "Reply OK" }] });
      out.claude = { ok: true, model: r.model };
    } catch (e) {
      out.claude = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  } else out.claude = { ok: false, error: "not configured" };
  out.firecrawl = { configured: firecrawlConfigured() };
  if (fc && firecrawlConfigured()) {
    try {
      const t0 = Date.now();
      const page = await findManufacturerDoc(mpn, "st.com");
      if (!page) out.firecrawl = { configured: true, ok: false, error: "no page found on st.com" };
      else {
        const ex = process.env.ANTHROPIC_API_KEY ? await claudeExtractDoc(mpn, page.markdown) : null;
        const norm = (t: string) => t.toLowerCase().replace(/[\s*_`#>|-]+/g, " ").trim();
        const body = norm(page.markdown);
        out.firecrawl = {
          configured: true,
          ok: true,
          ms: Date.now() - t0,
          url: page.url,
          title: page.title,
          markdownChars: page.markdown.length,
          lifecycle: ex?.lifecycle ? { ...ex.lifecycle, quoteOnPage: body.includes(norm(ex.lifecycle.quote)) } : null,
          facts: ex?.facts.map((f) => ({ ...f, quoteOnPage: body.includes(norm(f.quote)) })) ?? null,
        };
      }
    } catch (e) {
      out.firecrawl = { configured: true, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return NextResponse.json(out);
}
