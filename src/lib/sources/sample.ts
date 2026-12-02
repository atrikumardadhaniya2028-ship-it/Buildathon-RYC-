// TEST MODE ONLY. Explicitly labelled sample offers, used when no distributor
// credentials are configured. Distributor names are fictional on purpose so
// nothing here can be mistaken for a real company's live stock or price.

import type { RawOffer } from "./mouser";

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SELLERS = ["Synthetic Distributor A", "Synthetic Distributor B", "Synthetic Distributor C"];

export function sampleLookup(mpns: string[], currency = "USD", usdRate = 1): Record<string, RawOffer[]> {
  const fetchedAt = new Date().toISOString();
  const out: Record<string, RawOffer[]> = {};
  for (const mpn of mpns) {
    const h = hash(mpn.toUpperCase());
    const base = 0.05 + (h % 900) / 100; // 0.05 .. 9.05
    const offers: RawOffer[] = [];
    SELLERS.forEach((seller, i) => {
      const hh = hash(mpn + seller);
      if (hh % 7 === 0) return; // seller doesn't carry it
      const noStock = hh % 5 === 0;
      const factor = 0.85 + ((hh >>> 3) % 40) / 100;
      const moq = [1, 1, 10, 100][(hh >>> 5) % 4];
      offers.push({
        distributor: seller,
        source: "SAMPLE / SYNTHETIC DATA",
        mode: "sample",
        sku: `S${i}-${mpn.toUpperCase()}`,
        matchedMpn: mpn.toUpperCase(),
        manufacturer: null,
        stock: noStock ? 0 : ((hh >>> 7) % 5000) + 20,
        factoryLeadDays: [14, 28, 56, 84, null][(hh >>> 9) % 5],
        moq,
        multiple: moq,
        currency,
        priceBreaks: [
          { qty: 1, unitPrice: +(base * factor * usdRate).toFixed(4) },
          { qty: 100, unitPrice: +(base * factor * 0.8 * usdRate).toFixed(4) },
          { qty: 1000, unitPrice: +(base * factor * 0.65 * usdRate).toFixed(4) },
        ],
        lifecycle: hh % 13 === 0 ? "Obsolete" : hh % 11 === 0 ? "NRND" : null,
        url: null,
        fetchedAt,
        sourceUpdatedAt: null,
        authorized: true,
      });
    });
    out[mpn.toUpperCase()] = offers;
  }
  return out;
}
