// Independent validation. Each check re-derives facts from the raw retrieved data
// (not from the engine's results), counts every claim it verifies, and either passes,
// removes bad data (forcing a revision), or flags an uncertainty for the buyer.

import { bestBreak, normMpn, round } from "./engine";
import type { Assumptions, BomLine, CheckResult, Evaluation, Offer, Strategy } from "./types";

export type CheckOutcome = { results: CheckResult[]; removeOfferIds: Set<string>; removalReasons: Map<string, string>; corrections: string[] };

export function runChecks(
  lines: BomLine[],
  offers: Offer[],
  evals: Evaluation[],
  strategies: Strategy[],
  a: Assumptions,
  pass: number,
): CheckOutcome {
  const results: CheckResult[] = [];
  const remove = new Set<string>();
  const reasons = new Map<string, string>();
  const ev = new Map(evals.map((e) => [e.offerId, e]));
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const picked = [...new Set(strategies.flatMap((s) => s.picks.map((p) => p.offerId)).filter(Boolean) as string[])];
  const push = (r: Omit<CheckResult, "pass">) => results.push({ ...r, pass });
  const drop = (id: string, why: string) => {
    remove.add(id);
    reasons.set(id, why);
  };

  // 1. MPN accuracy: every offer, exact manufacturer part number only.
  const mism = offers.filter((o) => normMpn(o.matchedMpn) !== normMpn(lineById.get(o.lineId)!.mpn));
  mism.forEach((o) => drop(o.id, `offer is for ${o.matchedMpn}, BOM asks for ${lineById.get(o.lineId)!.mpn}`));
  push({
    id: "mpn",
    check: "MPN exact match",
    status: mism.length ? "fixed" : "pass",
    claims: offers.length,
    failures: mism.length,
    detail: mism.length
      ? `${mism.length} offer(s) were for a different part number: ${[...new Set(mism.map((o) => `${o.matchedMpn} ≠ ${lineById.get(o.lineId)!.mpn}`))].slice(0, 6).join(", ")}. Removed; no substitution without engineering and buyer approval.`
      : `All ${offers.length} offers match their BOM MPN exactly.`,
  });

  // 2. Quantities.
  const qtyBad: string[] = [];
  for (const id of picked) {
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    const l = lineById.get(o.lineId)!;
    const mult = o.multiple && o.multiple > 0 ? o.multiple : 1;
    if (e.buyQty < l.qty || e.buyQty < (o.moq ?? 1) || e.buyQty % mult !== 0) {
      qtyBad.push(`${l.mpn} @ ${o.distributor}`);
      drop(id, `buy qty ${e.buyQty} violates qty/MOQ/multiple`);
    }
  }
  push({
    id: "qty",
    check: "Quantity, MOQ and order multiple",
    status: qtyBad.length ? "fixed" : "pass",
    claims: picked.length,
    failures: qtyBad.length,
    detail: qtyBad.length ? `Invalid buy quantity, offer removed: ${qtyBad.join(", ")}` : `${picked.length} picked buy quantities meet required qty, MOQ and multiple.`,
  });

  // 3. Price math from raw price breaks.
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
      drop(id, "extended cost did not match recomputation from price breaks");
    }
  }
  push({
    id: "price",
    check: "Price-break and extended cost recomputation",
    status: priceBad.length ? "fixed" : "pass",
    claims: picked.length,
    failures: priceBad.length,
    detail: priceBad.length ? `Recomputed cost did not match, offer removed: ${priceBad.join(", ")}` : `${picked.length} picked line costs recomputed from raw price breaks; all match.`,
  });

  // 3b. Price-break optimisation: did we overlook a lower total at a higher quantity?
  const corrections: string[] = [];
  for (const id of picked) {
    if (remove.has(id)) continue;
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    if (e.extCost === null || !o.currency || !a.fxToDisplay[o.currency]) continue;
    const mult = o.multiple && o.multiple > 0 ? o.multiple : 1;
    const opt = bestBreak(o, e.buyQty, mult);
    const optCost = round(opt.cost * a.fxToDisplay[o.currency], 4);
    if (opt.qty > e.buyQty && optCost < e.extCost - 0.005) {
      corrections.push(`${o.matchedMpn} @ ${o.distributor}: buy ${opt.qty} for ${a.currency} ${round(optCost)} instead of ${e.buyQty} for ${a.currency} ${round(e.extCost)}`);
    }
  }
  push({
    id: "breaks",
    check: "Overlooked cheaper price break",
    status: corrections.length ? "fixed" : "pass",
    claims: picked.length,
    failures: corrections.length,
    detail: corrections.length ? `Lower total available at a higher break: ${corrections.slice(0, 5).join("; ")}. Quantities re-optimised.` : "No picked line can be bought cheaper by moving to a higher price break.",
  });

  // 4. Stock sufficiency.
  const unknownStock: string[] = [];
  const short: string[] = [];
  for (const id of picked) {
    const o = offerById.get(id)!;
    const e = ev.get(id)!;
    if (o.stock === null) unknownStock.push(`${o.matchedMpn} @ ${o.distributor}`);
    else if (o.stock < e.buyQty) short.push(`${o.matchedMpn} @ ${o.distributor} (${o.stock} on hand, need ${e.buyQty})`);
  }
  push({
    id: "stock",
    check: "Stock sufficiency",
    status: unknownStock.length || short.length ? "flag" : "pass",
    claims: picked.length,
    failures: unknownStock.length + short.length,
    detail:
      [short.length ? `Short: ${short.slice(0, 6).join("; ")}` : "", unknownStock.length ? `Stock unknown: ${unknownStock.slice(0, 6).join("; ")}` : "", "Stock on hand is not reserved until an order is placed."]
        .filter(Boolean)
        .join(" · "),
  });

  // 5. Lead time interpretation.
  const shortPicks = picked.map((id) => offerById.get(id)!).filter((o) => ev.get(o.id)!.coversQty !== true);
  const noLead = shortPicks.filter((o) => o.factoryLeadDays === null);
  push({
    id: "lead",
    check: "Lead time interpretation",
    status: noLead.length ? "flag" : "pass",
    claims: shortPicks.length,
    failures: noLead.length,
    detail:
      (noLead.length ? `${noLead.length} short line(s) have no published lead time; risk priced at 90 days and marked unknown (unsupported assumption). ` : "") +
      "Factory lead time is the seller's figure, not a delivery date; shipping and customs excluded.",
  });

  // 6. Freshness.
  const stale = offers.filter((o) => (Date.now() - Date.parse(o.fetchedAt)) / 60000 > a.maxOfferAgeMinutes);
  push({
    id: "fresh",
    check: "Source freshness",
    status: stale.length ? "flag" : "pass",
    claims: offers.length,
    failures: stale.length,
    detail: stale.length ? `${stale.length} offer(s) older than ${a.maxOfferAgeMinutes} min. Re-run before buying.` : `All ${offers.length} offers retrieved within ${a.maxOfferAgeMinutes} min; timestamp on each.`,
  });

  // 7. Currency.
  const noFx = offers.filter((o) => o.currency && !a.fxToDisplay[o.currency]);
  push({
    id: "fx",
    check: "Currency conversion",
    status: noFx.length ? "flag" : "pass",
    claims: offers.length,
    failures: noFx.length,
    detail: noFx.length
      ? `${noFx.length} offer(s) in ${[...new Set(noFx.map((o) => o.currency))].join(", ")} excluded: no FX rate given, so none was assumed.`
      : `All compared prices converted to ${a.currency} with your FX rates.`,
  });

  // 8. Lifecycle.
  const eol = picked.map((id) => offerById.get(id)!).filter((o) => o.lifecycle && /obsolete|nrnd|not recommended|eol/i.test(o.lifecycle));
  const hardEol = eol.filter((o) => /obsolete|eol/i.test(o.lifecycle!));
  if (a.avoidObsolete) hardEol.forEach((o) => drop(o.id, `lifecycle ${o.lifecycle}; buyer constraint: avoid obsolete`));
  push({
    id: "life",
    check: "Lifecycle status",
    status: a.avoidObsolete && hardEol.length ? "fixed" : eol.length ? "flag" : "pass",
    claims: picked.length,
    failures: eol.length,
    detail: eol.length ? `Lifecycle risk on picked parts: ${eol.map((o) => `${o.matchedMpn} (${o.lifecycle})`).join(", ")}` : "No picked part marked obsolete or NRND by its source (where published).",
  });

  // 8b. Deadline constraint.
  if (a.deadlineDays !== null) {
    const late = picked
      .map((id) => offerById.get(id)!)
      .filter((o) => ev.get(o.id)!.coversQty !== true && (o.factoryLeadDays === null || o.factoryLeadDays > a.deadlineDays!));
    push({
      id: "deadline",
      check: `Deadline (${a.deadlineDays} days)`,
      status: late.length ? "flag" : "pass",
      claims: picked.length,
      failures: late.length,
      detail: late.length
        ? `Cannot confirm within ${a.deadlineDays} days (short on stock, lead longer or unknown): ${[...new Set(late.map((o) => o.matchedMpn))].join(", ")}`
        : `Every picked line is in stock or has a factory lead within ${a.deadlineDays} days (shipping time not included).`,
    });
  }

  // 9. Coverage.
  const unresolved = lines.filter((l) => !offers.some((o) => o.lineId === l.id && ev.get(o.id)?.extCost != null && !remove.has(o.id)));
  push({
    id: "unresolved",
    check: "Every BOM line has a verified offer",
    status: unresolved.length ? "flag" : "pass",
    claims: lines.length,
    failures: unresolved.length,
    detail: unresolved.length ? `No verified offer for: ${unresolved.map((l) => l.mpn).join(", ")}` : `All ${lines.length} lines have at least one verified offer.`,
  });

  // 10. Totals.
  const totBad = strategies.filter((s) => Math.abs(round(s.partsCost + s.freightCost) - s.total) > 0.01);
  push({
    id: "totals",
    check: "Strategy totals",
    status: totBad.length ? "flag" : "pass",
    claims: strategies.length,
    failures: totBad.length,
    detail: totBad.length ? `Total mismatch in ${totBad.map((s) => s.label).join(", ")}` : "Parts + freight equals the stated total for all three strategies.",
  });

  return { results, removeOfferIds: remove, removalReasons: reasons, corrections };
}
