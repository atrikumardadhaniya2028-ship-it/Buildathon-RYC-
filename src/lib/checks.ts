// Self-verification. Each check re-derives facts independently of the engine and
// either passes, fixes the data (and forces a re-simulation), or flags it for the buyer.

import { normMpn, round } from "./engine";
import type { Assumptions, BomLine, CheckResult, Evaluation, Offer, Strategy } from "./types";

export type CheckOutcome = { results: CheckResult[]; removeOfferIds: Set<string> };

export function runChecks(
  lines: BomLine[],
  offers: Offer[],
  evals: Evaluation[],
  strategies: Strategy[],
  a: Assumptions,
): CheckOutcome {
  const results: CheckResult[] = [];
  const remove = new Set<string>();
  const ev = new Map(evals.map((e) => [e.offerId, e]));
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const picked = new Set(strategies.flatMap((s) => s.picks.map((p) => p.offerId)).filter(Boolean) as string[]);

  // 1. MPN accuracy: only exact manufacturer part number matches may be compared.
  const mism = offers.filter((o) => normMpn(o.matchedMpn) !== normMpn(lineById.get(o.lineId)!.mpn));
  mism.forEach((o) => remove.add(o.id));
  results.push({
    id: "mpn",
    check: "MPN exact match",
    status: mism.length ? "fixed" : "pass",
    detail: mism.length
      ? `Removed ${mism.length} offer(s) for a different part: ${[...new Set(mism.map((o) => `${o.matchedMpn} (asked ${lineById.get(o.lineId)!.mpn})`))].slice(0, 5).join(", ")}. No substitution without buyer approval.`
      : "Every compared offer matches the requested MPN exactly.",
  });

  // 2. Quantities: buy qty >= required, >= MOQ, and a whole multiple.
  const qtyBad: string[] = [];
  for (const id of picked) {
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    const l = lineById.get(o.lineId)!;
    const mult = o.multiple && o.multiple > 0 ? o.multiple : 1;
    if (e.buyQty < l.qty || e.buyQty < (o.moq ?? 1) || e.buyQty % mult !== 0) {
      qtyBad.push(`${l.mpn} @ ${o.distributor}`);
      remove.add(id);
    }
  }
  results.push({
    id: "qty",
    check: "Quantity, MOQ and order multiple",
    status: qtyBad.length ? "fixed" : "pass",
    detail: qtyBad.length ? `Invalid buy quantity removed: ${qtyBad.join(", ")}` : "All picked buy quantities meet required qty, MOQ and multiple.",
  });

  // 3. Price math: recompute each picked extended cost from the raw price breaks.
  const priceBad: string[] = [];
  for (const id of picked) {
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    const applicable = o.priceBreaks.filter((b) => b.qty <= e.buyQty);
    const br = applicable[applicable.length - 1];
    const fx = o.currency ? a.fxToDisplay[o.currency] : undefined;
    const expected = br && fx ? round(br.unitPrice * fx * e.buyQty, 4) : null;
    if (expected === null || e.extCost === null || Math.abs(expected - e.extCost) > 0.01) {
      priceBad.push(`${o.matchedMpn} @ ${o.distributor}`);
      remove.add(id);
    }
  }
  results.push({
    id: "price",
    check: "Price-break and extended cost recomputation",
    status: priceBad.length ? "fixed" : "pass",
    detail: priceBad.length ? `Recomputed cost did not match, offer removed: ${priceBad.join(", ")}` : "Every picked line cost recomputed from raw price breaks and matched.",
  });

  // 4. Stock sufficiency: never claim coverage the stock number doesn't support.
  const unknownStock: string[] = [];
  const short: string[] = [];
  for (const id of picked) {
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    if (o.stock === null) unknownStock.push(`${o.matchedMpn} @ ${o.distributor}`);
    else if (o.stock < e.buyQty) short.push(`${o.matchedMpn} @ ${o.distributor} (${o.stock} on hand, need ${e.buyQty})`);
  }
  results.push({
    id: "stock",
    check: "Stock sufficiency",
    status: unknownStock.length || short.length ? "flag" : "pass",
    detail:
      [
        short.length ? `Short: ${short.slice(0, 6).join("; ")}` : "",
        unknownStock.length ? `Stock unknown: ${unknownStock.slice(0, 6).join("; ")}` : "",
        "Stock on hand is not reserved until an order is placed.",
      ]
        .filter(Boolean)
        .join(" · "),
  });

  // 5. Lead time interpretation.
  const noLead = [...picked].map((id) => offerById.get(id)!).filter((o) => ev.get(o.id)!.coversQty !== true && o.factoryLeadDays === null);
  results.push({
    id: "lead",
    check: "Lead time interpretation",
    status: noLead.length ? "flag" : "pass",
    detail:
      (noLead.length
        ? `${noLead.length} short line(s) have no published lead time; risk priced at 90 days and marked unknown. `
        : "") + "Factory lead time is shown as published by the seller. It is not a delivery date and excludes shipping and customs.",
  });

  // 6. Freshness.
  const stale = offers.filter((o) => (Date.now() - Date.parse(o.fetchedAt)) / 60000 > a.maxOfferAgeMinutes);
  results.push({
    id: "fresh",
    check: "Source freshness",
    status: stale.length ? "flag" : "pass",
    detail: stale.length
      ? `${stale.length} offer(s) older than ${a.maxOfferAgeMinutes} min. Re-run before buying.`
      : `All offers retrieved within the last ${a.maxOfferAgeMinutes} min. Timestamps shown per offer.`,
  });

  // 7. Currency.
  const noFx = offers.filter((o) => o.currency && !a.fxToDisplay[o.currency]);
  results.push({
    id: "fx",
    check: "Currency consistency",
    status: noFx.length ? "flag" : "pass",
    detail: noFx.length
      ? `Excluded ${noFx.length} offer(s) in ${[...new Set(noFx.map((o) => o.currency))].join(", ")}: add an FX rate to compare them.`
      : `All compared prices converted to ${a.currency} with the FX rates you set.`,
  });

  // 8. Lifecycle.
  const eol = [...picked].map((id) => offerById.get(id)!).filter((o) => o.lifecycle && /obsolete|nrnd|not recommended|eol/i.test(o.lifecycle));
  results.push({
    id: "life",
    check: "Lifecycle status",
    status: eol.length ? "flag" : "pass",
    detail: eol.length ? `Picked parts with lifecycle risk: ${eol.map((o) => `${o.matchedMpn} (${o.lifecycle})`).join(", ")}` : "No picked part is marked obsolete or NRND by its source (where published).",
  });

  // 9. Unresolved lines.
  const unresolved = lines.filter((l) => !offers.some((o) => o.lineId === l.id && ev.get(o.id)?.extCost != null && !remove.has(o.id)));
  results.push({
    id: "unresolved",
    check: "Every BOM line sourced",
    status: unresolved.length ? "flag" : "pass",
    detail: unresolved.length ? `No verified offer for: ${unresolved.map((l) => l.mpn).join(", ")}` : "Every BOM line has at least one verified offer.",
  });

  // 10. Totals.
  const totBad = strategies.filter((s) => Math.abs(round(s.partsCost + s.freightCost) - s.total) > 0.01);
  results.push({
    id: "totals",
    check: "Strategy totals",
    status: totBad.length ? "flag" : "pass",
    detail: totBad.length ? `Total mismatch in ${totBad.map((s) => s.label).join(", ")}` : "Parts + freight equals the stated total for all three strategies.",
  });

  return { results, removeOfferIds: remove };
}
