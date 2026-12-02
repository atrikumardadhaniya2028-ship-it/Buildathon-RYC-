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
query Match($queries: [SupPartMatchQuery!]!) {
  supMultiMatch(queries: $queries, options: { requireAuthorizedSellers: true }) {
    reference
    parts {
      mpn
      manufacturer { name }
      sellers(authorizedOnly: true) {
        company { name }
        offers {
          sku
          inventoryLevel
          moq
          orderMultiple
          factoryLeadDays
          clickUrl
          updated
          prices { quantity price currency }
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
  prices: { quantity: number; price: number; currency: string }[];
};

export async function nexarLookup(mpns: string[]): Promise<Record<string, RawOffer[]>> {
  const t = await getToken();
  const res = await fetch("https://api.nexar.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
    body: JSON.stringify({
      query: QUERY,
      variables: { queries: mpns.map((m) => ({ mpn: m, limit: 1, reference: m.toUpperCase() })) },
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
          for (const p of o.prices || []) {
            (byCur[p.currency] ||= []).push({ qty: p.quantity, unitPrice: p.price });
          }
          const currencies = Object.keys(byCur);
          const list = currencies.length ? currencies : [null];
          for (const cur of list) {
            (out[ref] ||= []).push({
              distributor: s.company?.name || "Unknown seller",
              source: "Octopart via Nexar API",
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
            });
          }
        }
      }
    }
  }
  return out;
}
