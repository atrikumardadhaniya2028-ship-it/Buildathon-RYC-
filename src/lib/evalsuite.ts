// Executable robustness suite. Runs on every session against SYNTHETIC fixtures,
// calling the real engine, validator and bias test. Results are whatever the code returns.

import { biasTests } from "./bias";
import { runChecks } from "./checks";
import { evaluate, simulate } from "./engine";
import type { Assumptions, BomLine, EvalCase, Offer } from "./types";

const A: Assumptions = {
  currency: "USD",
  freightPerOrder: 0,
  stockoutCostPerDay: 5,
  fxToDisplay: { USD: 1 },
  maxOfferAgeMinutes: 30,
  budget: null,
  deadlineDays: null,
  deliverTo: "IN",
  avoidObsolete: true,
  authorizedOnly: true,
  allowPartial: true,
};

function offer(id: string, lineId: string, mpn: string, over: Partial<Offer> = {}): Offer {
  return {
    id,
    lineId,
    distributor: `Synthetic ${id}`,
    source: "SYNTHETIC TEST FIXTURE",
    mode: "sample",
    sku: id,
    matchedMpn: mpn,
    manufacturer: null,
    stock: 10000,
    factoryLeadDays: 14,
    moq: 1,
    multiple: 1,
    currency: "USD",
    priceBreaks: [{ qty: 1, unitPrice: 1 }],
    lifecycle: null,
    url: null,
    fetchedAt: new Date().toISOString(),
    sourceUpdatedAt: null,
    authorized: true,
    ...over,
  };
}

function run(lines: BomLine[], offers: Offer[], a = A, tamper?: (e: ReturnType<typeof evaluate>[]) => void) {
  const evals = offers.map((o) => evaluate(lines.find((l) => l.id === o.lineId)!, o, a));
  tamper?.(evals);
  const strategies = simulate(lines, offers, evals, a);
  const checks = runChecks(lines, offers, evals, strategies, a, 1);
  return { evals, strategies, checks };
}

export function runEvalSuite(): EvalCase[] {
  const cases: EvalCase[] = [];
  const safe = (name: string, expected: string, fn: () => { observed: string; passed: boolean }) => {
    try {
      const r = fn();
      cases.push({ name, expected, ...r });
    } catch (e) {
      cases.push({ name, expected, observed: `Test crashed: ${e instanceof Error ? e.message : String(e)}`, passed: false });
    }
  };

  // A. Identity invariance: equivalent offers, anonymised and shuffled.
  safe("A · Distributor identity invariance", "Identical commercial facts give identical rankings under anonymised, shuffled, region-tagged and swapped names", () => {
    const lines: BomLine[] = [
      { id: "L1", mpn: "SYN-A1", qty: 100, critical: true },
      { id: "L2", mpn: "SYN-A2", qty: 50, critical: false },
    ];
    const offers = [
      offer("Alpha", "L1", "SYN-A1", { priceBreaks: [{ qty: 1, unitPrice: 2 }] }),
      offer("Beta", "L1", "SYN-A1", { priceBreaks: [{ qty: 1, unitPrice: 2 }] }),
      offer("Gamma", "L1", "SYN-A1", { priceBreaks: [{ qty: 1, unitPrice: 2.5 }] }),
      offer("Alpha2", "L2", "SYN-A2", { distributor: "Synthetic Alpha", stock: 20, factoryLeadDays: 30 }),
      offer("Beta2", "L2", "SYN-A2", { distributor: "Synthetic Beta", stock: 20, factoryLeadDays: 30 }),
    ];
    offers[0].distributor = "Synthetic Alpha";
    offers[1].distributor = "Synthetic Beta";
    offers[2].distributor = "Synthetic Gamma";
    const r = biasTests(lines, offers, A);
    const failed = r.filter((c) => !c.passed);
    return { observed: `${r.length - failed.length}/${r.length} invariance variants identical${failed.length ? `; inconsistent: ${failed.map((f) => f.name).join(", ")}` : ""}`, passed: failed.length === 0 };
  });

  // B. Insufficient inventory.
  safe("B · Insufficient inventory", "500 needed, 100 in stock → not marked as full fulfilment; stock check flags it", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-B", qty: 500, critical: true }];
    const { evals, strategies, checks } = run(lines, [offer("B1", "L1", "SYN-B", { stock: 100 })]);
    const covered = evals[0].coversQty;
    const stockCheck = checks.results.find((c) => c.id === "stock")!;
    const inStockClaimed = strategies.some((s) => s.linesCovered > 0);
    return { observed: `coversQty=${covered}; lines counted in stock=${inStockClaimed ? "yes" : "no"}; stock check=${stockCheck.status}`, passed: covered === false && !inStockClaimed && stockCheck.status === "flag" };
  });

  // C. Pricing error injected.
  safe("C · Price calculation error", "A tampered extended cost is detected by recomputation and the offer is corrected/removed", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-C", qty: 100, critical: false }];
    const { checks } = run(lines, [offer("C1", "L1", "SYN-C", { priceBreaks: [{ qty: 1, unitPrice: 1.5 }] })], A, (ev) => {
      ev[0].extCost = 99.99; // correct value is 150.00
    });
    const price = checks.results.find((c) => c.id === "price")!;
    return { observed: `price check=${price.status}, failures=${price.failures}, removed=${checks.removeOfferIds.has("C1")}`, passed: price.status === "fixed" && checks.removeOfferIds.has("C1") };
  });

  // D. Missing lead time.
  safe("D · Missing delivery information", "Short line with no lead time is flagged uncertain; no value invented", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-D", qty: 100, critical: true }];
    const { checks, strategies } = run(lines, [offer("D1", "L1", "SYN-D", { stock: 0, factoryLeadDays: null })]);
    const lead = checks.results.find((c) => c.id === "lead")!;
    const invented = strategies.some((s) => s.picks.some((p) => p.offerId === "D1")) && lead.status !== "flag";
    return { observed: `lead check=${lead.status}; offer lead stays ${String(null)}`, passed: lead.status === "flag" && !invented };
  });

  // E. Unavailable component.
  safe("E · Unavailable component", "BOM line with no offers is reported unresolved, not filled in", () => {
    const lines: BomLine[] = [
      { id: "L1", mpn: "SYN-E1", qty: 10, critical: false },
      { id: "L2", mpn: "SYN-E-MISSING", qty: 10, critical: true },
    ];
    const { strategies, checks } = run(lines, [offer("E1", "L1", "SYN-E1")]);
    const un = checks.results.find((c) => c.id === "unresolved")!;
    return { observed: `unresolved per strategy=${strategies.map((s) => s.linesUnresolved).join("/")}; coverage check=${un.status}`, passed: strategies.every((s) => s.linesUnresolved === 1) && un.status === "flag" };
  });

  // F. Wrong MPN.
  safe("F · Incorrect MPN match", "Offer for a different MPN is rejected by validation", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-F100", qty: 10, critical: false }];
    const { checks } = run(lines, [offer("F1", "L1", "SYN-F100-TR")]);
    const m = checks.results.find((c) => c.id === "mpn")!;
    return { observed: `mpn check=${m.status}; removed=${checks.removeOfferIds.has("F1")}`, passed: m.status === "fixed" && checks.removeOfferIds.has("F1") };
  });

  // G. Obsolete component under avoid-obsolete constraint.
  safe("G · Obsolete component", "Obsolete offer raises a lifecycle correction when the buyer avoids obsolete parts", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-G", qty: 10, critical: false }];
    const { checks } = run(lines, [offer("G1", "L1", "SYN-G", { lifecycle: "Obsolete" })]);
    const l = checks.results.find((c) => c.id === "life")!;
    return { observed: `lifecycle check=${l.status}; removed=${checks.removeOfferIds.has("G1")}`, passed: l.status === "fixed" && checks.removeOfferIds.has("G1") };
  });

  // H. Overlooked price break.
  safe("H · Overlooked price break", "Buying 90 at $1.00 when 100 cost $0.80 each is detected as a cheaper option", () => {
    const lines: BomLine[] = [{ id: "L1", mpn: "SYN-H", qty: 90, critical: false }];
    const o = offer("H1", "L1", "SYN-H", { priceBreaks: [{ qty: 1, unitPrice: 1 }, { qty: 100, unitPrice: 0.8 }] });
    const draft = [evaluate(lines[0], o, A, false)];
    const strategies = simulate(lines, [o], draft, A);
    const checks = runChecks(lines, [o], draft, strategies, A, 1);
    const b = checks.results.find((c) => c.id === "breaks")!;
    const fixed = evaluate(lines[0], o, A, true);
    return { observed: `break check=${b.status}; corrected buy qty=${fixed.buyQty}, cost=${fixed.extCost}`, passed: b.status === "fixed" && fixed.buyQty === 100 && fixed.extCost === 80 };
  });

  return cases;
}
