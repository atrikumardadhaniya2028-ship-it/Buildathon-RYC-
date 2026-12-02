// Nexar (Octopart) GraphQL client (server-side only).
// Free evaluation app has a small LIFETIME part quota, so we request limit: 1 per MPN.

import type { PriceBreak } from "../types";
import type { RawOffer } from "./mouser";

let token: { value: string; exp: number } | null = null;

export function nexarConfigured() {
  return Boolean(process.env.NEXAR_CLIENT_ID && process.env.NEXAR_CLIENT_SECRET);
}

async function getToken() {
  if (token && token.exp > Date.now() + 60000) return token.value;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: process.env.NEXAR_CLIENT_ID || "",
    client_secret: process.env.NEXAR_CLIENT_SECRET || "",
    scope: "supply.domain",
  });
  const res = await fetch("https://identity.nexar.com/connect/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Nexar auth HTTP ${res.status}`);
  const j = await res.json();
  token = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return token.value;
}

const QUERY = `
query Match($queries: [SupPartMatchQuery!]!, $country: String!, $currency: String!, $auth: Boolean!) {
  supMultiMatch(queries: $queries, country: $country, currency: $currency) {
    reference
    parts {
      mpn
      manufacturer { name }
      sellers(authorizedOnly: $auth) {
        company { name }
        offers {
          sku
          inventoryLevel
          moq
          orderMultiple
          factoryLeadDays
          clickUrl
          updated
          prices { quantity price currency convertedPrice convertedCurrency }
        }
      }
    }
  }
}`;

type NexarOffer = {
  sku: string | null;
  inventoryLevel: number | null;
  moq: number | null;
  orderMultiple: number | null;
  factoryLeadDays: number | null;
  clickUrl: string | null;
  updated: string | null;
  prices: { quantity: number; price: number; currency: string; convertedPrice: number | null; convertedCurrency: string | null }[];
};

export type NexarOpts = { country: string; currency: string; authorizedOnly: boolean };

export async function nexarLookup(mpns: string[], opts: NexarOpts): Promise<Record<string, RawOffer[]>> {
  const t = await getToken();
  const res = await fetch("https://api.nexar.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
    body: JSON.stringify({
      query: QUERY,
      variables: { queries: mpns.map((m) => ({ mpn: m, limit: 1, reference: m.toUpperCase() })), country: opts.country, currency: opts.currency, auth: opts.authorizedOnly },
    }),
    cache: "no-store",
  });
  const fetchedAt = new Date().toISOString();
  if (!res.ok) throw new Error(`Nexar HTTP ${res.status}`);
  const j = await res.json();
  if (j.errors?.length) throw new Error(`Nexar: ${j.errors.map((e: { message: string }) => e.message).join("; ")}`);
  const out: Record<string, RawOffer[]> = {};
  for (const m of mpns) out[m.toUpperCase()] = [];
  for (const r of j.data?.supMultiMatch || []) {
    const ref = String(r.reference || "").toUpperCase();
    for (const part of r.parts || []) {
      for (const s of part.sellers || []) {
        const offers: NexarOffer[] = s.offers || [];
        // Group by currency: one offer per seller+sku+currency.
        for (const o of offers) {
          const byCur: Record<string, PriceBreak[]> = {};
          // Prefer Nexar's own conversion into the requested currency (source-attributed), else native.
          const conv = (o.prices || []).filter((p) => p.convertedPrice != null && p.convertedCurrency === opts.currency);
          if (conv.length) for (const p of conv) (byCur[opts.currency] ||= []).push({ qty: p.quantity, unitPrice: p.convertedPrice as number });
          else for (const p of o.prices || []) (byCur[p.currency] ||= []).push({ qty: p.quantity, unitPrice: p.price });
          const currencies = Object.keys(byCur);
          const list = currencies.length ? currencies : [null];
          for (const cur of list) {
            (out[ref] ||= []).push({
              distributor: s.company?.name || "Unknown seller",
              source: conv.length && cur === opts.currency && (o.prices || []).some((p) => p.currency !== opts.currency) ? `Octopart via Nexar API (price converted to ${opts.currency} by Nexar)` : "Octopart via Nexar API",
              mode: "live",
              sku: o.sku,
              matchedMpn: part.mpn || "",
              manufacturer: part.manufacturer?.name || null,
              stock: o.inventoryLevel ?? null,
              factoryLeadDays: o.factoryLeadDays ?? null,
              moq: o.moq ?? null,
              multiple: o.orderMultiple ?? null,
              currency: cur,
              priceBreaks: cur ? byCur[cur].sort((a, b) => a.qty - b.qty) : [],
              lifecycle: null,
              url: o.clickUrl,
              fetchedAt,
              sourceUpdatedAt: o.updated,
              authorized: opts.authorizedOnly ? true : null,
              raw: { seller: s.company?.name, sku: o.sku, inventoryLevel: o.inventoryLevel, moq: o.moq, orderMultiple: o.orderMultiple, factoryLeadDays: o.factoryLeadDays, updated: o.updated, prices: o.prices, clickUrl: o.clickUrl },
            });
          }
        }
      }
    }
  }
  return out;
}
