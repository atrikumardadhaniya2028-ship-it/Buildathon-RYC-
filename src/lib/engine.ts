// Deterministic sourcing math. All money, quantity and stock logic lives here,
// never in the language model.

import type { Assumptions, BomLine, Evaluation, Offer, Pick, Strategy, StrategyKey } from "./types";

export const normMpn = (s: string) => s.toUpperCase().replace(/\s+/g, "");

// Unknown lead times are priced at this many days for risk only. Shown in the UI as an assumption.
export const UNKNOWN_LEAD_RISK_DAYS = 90;

const loose = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
export function looseMatch(a: string, b: string) {
  const x = loose(a), y = loose(b);
  return x === y || x.startsWith(y) || y.startsWith(x);
}

// strict=false is the first-pass draft: it accepts the search engine's closest match,
// as a quick human first pass would. Validation then enforces exact MPN matches.
export function evaluate(line: BomLine, o: Offer, a: Assumptions, strict = true): Evaluation {
  const notes: string[] = [];
  const ev: Evaluation = {
    offerId: o.id,
    buyQty: line.qty,
    unitPrice: null,
    extCost: null,
    coversQty: null,
    priceBreakUsed: null,
    notes,
  };
  if (normMpn(o.matchedMpn) !== normMpn(line.mpn)) {
    if (strict || !looseMatch(o.matchedMpn, line.mpn)) {
      notes.push(`MPN mismatch: offer is for ${o.matchedMpn}`);
      return ev;
    }
    notes.push(`Draft accepted closest match ${o.matchedMpn}`);
  }
  if (!o.priceBreaks.length || !o.currency) {
    notes.push("No price published: price unknown");
    return ev;
  }
  const fx = a.fxToDisplay[o.currency];
  if (!fx) {
    notes.push(`No FX rate for ${o.currency} → ${a.currency}: excluded from comparison`);
    return ev;
  }
  const moq = o.moq ?? 1;
  const mult = o.multiple && o.multiple > 0 ? o.multiple : 1;
  if (o.moq === null) notes.push("MOQ not published: treated as 1, confirm with seller");
  let buy = Math.max(line.qty, moq, o.priceBreaks[0].qty);
  buy = Math.ceil(buy / mult) * mult;
  if (buy > line.qty) notes.push(`Buy ${buy} (MOQ ${moq}, multiple ${mult}) for ${line.qty} required`);
  let br = o.priceBreaks[0];
  for (const b of o.priceBreaks) if (b.qty <= buy) br = b;
  if (strict) {
    // Price-break optimisation: buying up to a higher break can cost less in total.
    const opt = bestBreak(o, buy, mult);
    if (opt.qty !== buy) {
      notes.push(`Buying ${opt.qty} (price break) costs less than ${buy}`);
      buy = opt.qty;
      br = opt.br;
    }
  }
  ev.buyQty = buy;
  ev.priceBreakUsed = br.qty;
  ev.unitPrice = round(br.unitPrice * fx, 6);
  ev.extCost = round(br.unitPrice * fx * buy, 4);
  ev.coversQty = o.stock === null ? null : o.stock >= buy;
  if (o.stock === null) notes.push("Stock not published: unknown");
  if (o.lifecycle && /obsolete|nrnd|not recommended|eol/i.test(o.lifecycle)) notes.push(`Lifecycle: ${o.lifecycle}`);
  return ev;
}

export function bestBreak(o: Offer, minBuy: number, mult: number) {
  let best = { qty: minBuy, br: o.priceBreaks[0], cost: Infinity };
  for (const b of o.priceBreaks) if (b.qty <= minBuy) best = { qty: minBuy, br: b, cost: b.unitPrice * minBuy };
  for (const b of o.priceBreaks) {
    if (b.qty <= minBuy) continue;
    const q = Math.ceil(b.qty / mult) * mult;
    const c = b.unitPrice * q;
    if (c < best.cost - 1e-9 && (o.stock === null || q <= Math.max(o.stock, minBuy))) best = { qty: q, br: b, cost: c };
  }
  return best;
}

export const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// A distributor-independent fingerprint of an offer's commercial facts. Used for
// tie-breaking and by the bias test, so identity and list order can never decide a pick.
export function factKey(o: Offer, e: Evaluation) {
  return [e.extCost, e.buyQty, o.stock, o.factoryLeadDays, o.moq, o.multiple, o.currency, o.lifecycle].join("|");
}

type Cand = { o: Offer; e: Evaluation };

function leadRiskDays(c: Cand) {
  return c.o.factoryLeadDays ?? UNKNOWN_LEAD_RISK_DAYS;
}

function riskCost(line: BomLine, c: Cand, a: Assumptions) {
  if (c.e.coversQty === true) return 0;
  const days = leadRiskDays(c);
  return (line.critical ? 1 : 0.25) * a.stockoutCostPerDay * days;
}

function cmp(...pairs: [number, number][]) {
  for (const [x, y] of pairs) if (x !== y) return x - y;
  return 0;
}

function tieBreak(a: Cand, b: Cand) {
  const ka = factKey(a.o, a.e);
  const kb = factKey(b.o, b.e);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

const coverRank = (c: Cand) => (c.e.coversQty === true ? 0 : c.e.coversQty === null ? 1 : 2);

export function simulate(lines: BomLine[], offers: Offer[], evals: Evaluation[], a: Assumptions): Strategy[] {
  const evalById = new Map(evals.map((e) => [e.offerId, e]));
  const cands = new Map<string, Cand[]>();
  for (const l of lines) cands.set(l.id, []);
  for (const o of offers) {
    const e = evalById.get(o.id);
    if (e && e.extCost !== null) cands.get(o.lineId)?.push({ o, e });
  }

  const choose = (key: StrategyKey): { picks: Pick[]; chosen: Map<string, Cand> } => {
    const chosen = new Map<string, Cand>();
    const picks: Pick[] = [];
    for (const l of lines) {
      let cs = [...(cands.get(l.id) || [])];
      if (!a.allowPartial) {
        // Partial fulfilment not allowed: only offers whose stock covers the line, if any exist.
        const full = cs.filter((c) => c.e.coversQty === true);
        if (full.length) cs = full;
      }
      if (!cs.length) {
        picks.push({ lineId: l.id, offerId: null, reason: "No usable offer found" });
        continue;
      }
      if (key === "cheapest") {
        cs.sort((x, y) => cmp([x.e.extCost!, y.e.extCost!]) || tieBreak(x, y));
      } else if (key === "fastest") {
        cs.sort(
          (x, y) => cmp([coverRank(x), coverRank(y)], [leadRiskDays(x), leadRiskDays(y)], [x.e.extCost!, y.e.extCost!]) || tieBreak(x, y),
        );
      } else {
        cs.sort((x, y) => cmp([x.e.extCost! + riskCost(l, x, a), y.e.extCost! + riskCost(l, y, a)]) || tieBreak(x, y));
      }
      chosen.set(l.id, cs[0]);
    }

    // Balanced: consolidate orders when the extra parts cost is below the freight saved.
    if (key === "balanced" && a.freightPerOrder > 0) {
      for (let pass = 0; pass < 3; pass++) {
        let changed = false;
        const count = new Map<string, number>();
        for (const c of chosen.values()) count.set(c.o.distributor, (count.get(c.o.distributor) || 0) + 1);
        for (const l of lines) {
          const cur = chosen.get(l.id);
          if (!cur || count.get(cur.o.distributor) !== 1) continue; // only lines that alone create an order
          const alts = (cands.get(l.id) || [])
            .filter((c) => c.o.distributor !== cur.o.distributor && (count.get(c.o.distributor) || 0) > 0)
            .filter((c) => riskCost(l, c, a) <= riskCost(l, cur, a))
            .map((c) => ({ c, extra: c.e.extCost! - cur.e.extCost! }))
            .filter((x) => x.extra < a.freightPerOrder)
            .sort((x, y) => x.extra - y.extra || tieBreak(x.c, y.c));
          if (alts.length) {
            count.set(cur.o.distributor, 0);
            count.set(alts[0].c.o.distributor, (count.get(alts[0].c.o.distributor) || 0) + 1);
            chosen.set(l.id, alts[0].c);
            changed = true;
          }
        }
        if (!changed) break;
      }
    }

    for (const l of lines) {
      const c = chosen.get(l.id);
      if (!c) continue;
      const why =
        key === "cheapest"
          ? "Lowest extended cost after MOQ, multiple and price break"
          : key === "fastest"
            ? c.e.coversQty
              ? "Stock on hand covers required quantity"
              : "No seller has enough stock; shortest factory lead time"
            : "Lowest cost plus stockout risk, consolidated to save freight";
      picks.push({ lineId: l.id, offerId: c.o.id, reason: why });
    }
    picks.sort((x, y) => lines.findIndex((l) => l.id === x.lineId) - lines.findIndex((l) => l.id === y.lineId));
    return { picks, chosen };
  };

  const meta: Record<StrategyKey, [string, string]> = {
    cheapest: ["Cheapest", "Minimise total component cost"],
    fastest: ["Fastest", "Prefer stock on hand, then shortest factory lead time"],
    balanced: ["Balanced", "Minimise parts cost + stockout risk, consolidate orders below freight cost"],
  };

  return (["cheapest", "fastest", "balanced"] as StrategyKey[]).map((key) => {
    const { picks, chosen } = choose(key);
    const parts = [...chosen.values()].reduce((s, c) => s + c.e.extCost!, 0);
    const dists = new Set([...chosen.values()].map((c) => c.o.distributor));
    const risk = lines.reduce((s, l) => {
      const c = chosen.get(l.id);
      return s + (c ? riskCost(l, c, a) : 0);
    }, 0);
    const short = [...chosen.values()].filter((c) => c.e.coversQty !== true);
    const byDist = new Map<string, number>();
    for (const c of chosen.values()) byDist.set(c.o.distributor, (byDist.get(c.o.distributor) || 0) + c.e.extCost!);
    return {
      key,
      label: meta[key][0],
      rule: meta[key][1],
      picks,
      partsCost: round(parts),
      freightCost: round(dists.size * a.freightPerOrder),
      stockoutRisk: round(risk),
      total: round(parts + dists.size * a.freightPerOrder),
      orders: dists.size,
      linesCovered: [...chosen.values()].filter((c) => c.e.coversQty === true).length,
      linesUnresolved: lines.length - chosen.size,
      maxLeadDaysForShortLines: short.length ? Math.max(...short.map(leadRiskDays)) : null,
      linesShort: [...chosen.values()].filter((c) => c.e.coversQty === false).length,
      linesMissingData: [...chosen.values()].filter((c) => c.o.stock === null || (c.e.coversQty !== true && c.o.factoryLeadDays === null)).length,
      constraintViolations: [
        ...(a.budget !== null && parts > a.budget ? [`Over budget by ${a.currency} ${round(parts - a.budget)}`] : []),
        ...(!a.allowPartial ? lines.filter((l) => chosen.get(l.id)?.e.coversQty === false).map((l) => `${l.mpn}: partial fulfilment only`) : []),
        ...(a.deadlineDays !== null
          ? lines
              .filter((l) => {
                const c = chosen.get(l.id);
                return c && c.e.coversQty !== true && (c.o.factoryLeadDays === null || c.o.factoryLeadDays > a.deadlineDays!);
              })
              .map((l) => `${l.mpn}: may miss ${a.deadlineDays}-day deadline`)
          : []),
        ...lines.filter((l) => !chosen.get(l.id)).map((l) => `${l.mpn}: unresolved`),
      ],
      concentration: [...byDist.entries()]
        .map(([distributor, v]) => ({ distributor, share: parts ? round(v / parts, 4) : 0 }))
        .sort((x, y) => y.share - x.share),
    };
  });
}
