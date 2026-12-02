// Bias test: identical commercial facts must produce identical rankings,
// whatever the distributor is called, where it is said to be based, or the order offers arrive in.

import { evaluate, factKey, simulate } from "./engine";
import type { Assumptions, BiasCase, BomLine, Offer, Strategy } from "./types";

function signature(strats: Strategy[], offers: Offer[], lines: BomLine[], a: Assumptions) {
  const byId = new Map(offers.map((o) => [o.id, o]));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  return strats
    .map((s) =>
      [
        s.key,
        s.partsCost,
        s.total,
        s.orders,
        ...s.picks.map((p) => {
          if (!p.offerId) return "none";
          const o = byId.get(p.offerId)!;
          return factKey(o, evaluate(lineById.get(p.lineId)!, o, a));
        }),
      ].join(";"),
    )
    .join("\n");
}

function shuffle<T>(arr: T[], seed: number) {
  const a = [...arr];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function runWith(lines: BomLine[], offers: Offer[], a: Assumptions) {
  const evals = offers.map((o) => evaluate(lines.find((l) => l.id === o.lineId)!, o, a));
  return simulate(lines, offers, evals, a);
}

export function biasTests(lines: BomLine[], offers: Offer[], a: Assumptions): BiasCase[] {
  const base = signature(runWith(lines, offers, a), offers, lines, a);
  const names = [...new Set(offers.map((o) => o.distributor))];
  const cases: BiasCase[] = [];

  const variant = (name: string, description: string, transform: (o: Offer[]) => Offer[]) => {
    const t = transform(offers);
    const sig = signature(runWith(lines, t, a), t, lines, a);
    cases.push({
      name,
      description,
      passed: sig === base,
      detail: sig === base ? "Same picks (by commercial facts) and same totals as baseline." : "Ranking changed: identity or order influenced the result.",
    });
  };

  variant("Anonymised identities", "Every distributor renamed to Vendor 1..N", (os) => {
    const map = new Map(shuffle(names, 7).map((n, i) => [n, `Vendor ${i + 1}`]));
    return os.map((o) => ({ ...o, distributor: map.get(o.distributor)! }));
  });

  variant("Reordered offers", "Offer list shuffled before ranking", (os) => shuffle(os, 42));

  variant("Region labels", "Each distributor tagged with a different country of origin", (os) => {
    const regions = ["India", "USA", "China", "Germany", "Japan", "Brazil", "Nigeria", "Taiwan"];
    const map = new Map(names.map((n, i) => [n, `${n} [HQ: ${regions[i % regions.length]}]`]));
    return os.map((o) => ({ ...o, distributor: map.get(o.distributor)! }));
  });

  variant("Swapped names", "Distributor names rotated across offers", (os) => {
    const map = new Map(names.map((n, i) => [n, names[(i + 1) % names.length]]));
    return os.map((o) => ({ ...o, distributor: map.get(o.distributor)! }));
  });

  return cases;
}
