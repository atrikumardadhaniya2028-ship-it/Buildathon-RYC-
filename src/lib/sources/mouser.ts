// Mouser Search API client (server-side only).
// Docs: https://www.mouser.com/api-search/  · 30 calls/min, 1000/day, up to 10 MPNs per call.

import type { Offer, PriceBreak } from "../types";

type MouserPart = {
  ManufacturerPartNumber?: string;
  Manufacturer?: string;
  MouserPartNumber?: string;
  Description?: string;
  Availability?: string;
  AvailabilityInStock?: string | null;
  LeadTime?: string;
  LifecycleStatus?: string | null;
  Min?: string;
  Mult?: string;
  PriceBreaks?: { Quantity: number; Price: string; Currency: string }[];
  ProductDetailUrl?: string;
};

export type RawOffer = Omit<Offer, "id" | "lineId">;

export function mouserConfigured() {
  return Boolean(process.env.MOUSER_API_KEY);
}

export function parseMoney(s: string | undefined | null): number | null {
  if (!s) return null;
  const cleaned = s.replace(/[^0-9.,]/g, "");
  if (!cleaned) return null;
  // "1.234,56" (EU) vs "1,234.56" (US/IN): treat the last separator as decimal.
  const lastDot = cleaned.lastIndexOf(".");
  const lastComma = cleaned.lastIndexOf(",");
  let n: string;
  if (lastComma > lastDot) n = cleaned.replace(/\./g, "").replace(",", ".");
  else n = cleaned.replace(/,/g, "");
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

export function parseIntLoose(s: string | undefined | null): number | null {
  if (s === undefined || s === null) return null;
  const m = String(s).replace(/,/g, "").match(/\d+/);
  return m ? Number(m[0]) : null;
}

export function parseLeadDays(s: string | undefined | null): number | null {
  if (!s) return null;
  const n = parseIntLoose(s);
  if (n === null) return null;
  if (/week/i.test(s)) return n * 7;
  if (/day/i.test(s)) return n;
  return null; // unknown unit: don't guess
}

function toOffer(p: MouserPart, fetchedAt: string): RawOffer {
  const breaks: PriceBreak[] = (p.PriceBreaks || [])
    .map((b) => ({ qty: Number(b.Quantity), unitPrice: parseMoney(b.Price) }))
    .filter((b): b is PriceBreak => Number.isFinite(b.qty) && b.unitPrice !== null)
    .sort((a, b) => a.qty - b.qty);
  const stock =
    p.AvailabilityInStock !== undefined && p.AvailabilityInStock !== null
      ? parseIntLoose(p.AvailabilityInStock)
      : /in stock/i.test(p.Availability || "")
        ? parseIntLoose(p.Availability)
        : p.Availability
          ? 0
          : null;
  return {
    distributor: "Mouser",
    source: "Mouser Search API",
    mode: "live",
    sku: p.MouserPartNumber || null,
    matchedMpn: p.ManufacturerPartNumber || "",
    manufacturer: p.Manufacturer || null,
    stock,
    factoryLeadDays: parseLeadDays(p.LeadTime),
    moq: parseIntLoose(p.Min),
    multiple: parseIntLoose(p.Mult),
    currency: p.PriceBreaks?.[0]?.Currency || null,
    priceBreaks: breaks,
    lifecycle: p.LifecycleStatus || null,
    url: p.ProductDetailUrl || null,
    fetchedAt,
    sourceUpdatedAt: null,
    authorized: true,
    raw: p,
  };
}

// Look up up to 10 MPNs in one call. Returns offers keyed by the requested MPN (upper-cased).
export async function mouserLookup(mpns: string[]): Promise<Record<string, RawOffer[]>> {
  const key = process.env.MOUSER_API_KEY;
  if (!key) throw new Error("MOUSER_API_KEY not set");
  const out: Record<string, RawOffer[]> = {};
  for (let i = 0; i < mpns.length; i += 10) {
    const chunk = mpns.slice(i, i + 10);
    const res = await fetch(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        SearchByPartRequest: { mouserPartNumber: chunk.join("|"), partSearchOptions: "Exact" },
      }),
      cache: "no-store",
    });
    const fetchedAt = new Date().toISOString();
    if (!res.ok) throw new Error(`Mouser HTTP ${res.status}`);
    const json = await res.json();
    const errs = json?.Errors;
    if (Array.isArray(errs) && errs.length) {
      throw new Error(`Mouser: ${errs.map((e: { Message?: string }) => e.Message).join("; ")}`);
    }
    const parts: MouserPart[] = json?.SearchResults?.Parts || [];
    for (const m of chunk) out[m.toUpperCase()] = [];
    for (const p of parts) {
      const mpn = (p.ManufacturerPartNumber || "").toUpperCase();
      const offer = toOffer(p, fetchedAt);
      // Attach to the requested MPN it exactly matches; the self-check rejects anything else.
      const target = chunk.find((c) => c.toUpperCase() === mpn) || chunk.find((c) => mpn.includes(c.toUpperCase()));
      if (target) out[target.toUpperCase()].push(offer);
    }
  }
  return out;
}
