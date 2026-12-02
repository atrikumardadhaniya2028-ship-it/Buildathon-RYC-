// The harness loop: Research → Analyse → Simulate → Self-check (revise until clean)
// → Bias test → Recommend (Claude, verified) → Memory.

import { biasTests } from "./bias";
import { claudeConfigured, claudeNameProbe, claudeRecommend } from "./claude";
import { evaluate, round } from "./engine";
import { simulate } from "./engine";
import { runChecks } from "./checks";
import { getCached, lastRunFor, putCached, rememberRun } from "./memory";
import { mouserConfigured, mouserLookup, type RawOffer } from "./sources/mouser";
import { nexarConfigured, nexarLookup } from "./sources/nexar";
import { sampleLookup } from "./sources/sample";
import type { Assumptions, AuditEntry, BiasCase, BomLine, Offer, RunResult, Strategy, StrategyKey } from "./types";

type Source = { name: string; lookup: (mpns: string[]) => Promise<Record<string, RawOffer[]>> };

export async function runPipeline(lines: BomLine[], a: Assumptions, forceSample: boolean): Promise<RunResult> {
  const startedAt = new Date().toISOString();
  const audit: AuditEntry[] = [];
  const log = (step: AuditEntry["step"], msg: string) => audit.push({ t: new Date().toISOString(), step, msg });
  const modes = { mouser: "not configured", nexar: "not configured", claude: claudeConfigured() ? "configured" : "not configured" };

  // ---------- Memory ----------
  const bomKey = lines.map((l) => `${l.mpn.toUpperCase()}x${l.qty}`).sort().join(",");
  const prev = lastRunFor(bomKey);
  log("memory", prev ? `Found previous run of this BOM (${prev.at}): recommended ${prev.recommended}, total ${prev.total}.` : "No previous run of this BOM in memory.");

  // ---------- Research ----------
  const sources: Source[] = [];
  if (!forceSample && mouserConfigured()) sources.push({ name: "Mouser Search API", lookup: mouserLookup });
  if (!forceSample && nexarConfigured()) sources.push({ name: "Octopart via Nexar API", lookup: nexarLookup });
  if (!sources.length) {
    sources.push({ name: "SAMPLE DATA", lookup: async (m) => sampleLookup(m) });
    log("research", forceSample ? "Test mode selected: using labelled SAMPLE DATA, not live offers." : "No distributor credentials configured: using labelled SAMPLE DATA, not live offers.");
  }

  const mpns = [...new Set(lines.map((l) => l.mpn.toUpperCase()))];
  const rawByMpn: Record<string, RawOffer[]> = Object.fromEntries(mpns.map((m) => [m, []]));
  for (const src of sources) {
    const fresh: string[] = [];
    let cached = 0;
    for (const m of mpns) {
      const c = src.name === "SAMPLE DATA" ? null : getCached(src.name, m, a.maxOfferAgeMinutes);
      if (c) {
        rawByMpn[m].push(...c.offers);
        cached++;
      } else fresh.push(m);
    }
    if (cached) log("memory", `${src.name}: reused ${cached} cached lookup(s) younger than ${a.maxOfferAgeMinutes} min (saves API quota).`);
    if (!fresh.length) continue;
    try {
      const res = await src.lookup(fresh);
      let n = 0;
      for (const m of fresh) {
        const os = res[m] || [];
        n += os.length;
        rawByMpn[m].push(...os);
        if (src.name !== "SAMPLE DATA") putCached(src.name, m, { fetchedAt: os[0]?.fetchedAt || new Date().toISOString(), offers: os });
      }
      log("research", `${src.name}: queried ${fresh.length} MPN(s), received ${n} offer(s).`);
      if (src.name.startsWith("Mouser")) modes.mouser = "live";
      if (src.name.startsWith("Octopart")) modes.nexar = "live";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log("research", `${src.name} failed: ${msg}. Its offers are missing from this run, not replaced.`);
      if (src.name.startsWith("Mouser")) modes.mouser = `error: ${msg}`;
      if (src.name.startsWith("Octopart")) modes.nexar = `error: ${msg}`;
    }
  }

  // De-duplicate: Mouser direct beats Mouser-as-seen-by-Octopart.
  let offers: Offer[] = [];
  let k = 0;
  for (const l of lines) {
    const raw = rawByMpn[l.mpn.toUpperCase()] || [];
    const hasDirectMouser = raw.some((r) => r.source === "Mouser Search API");
    let dropped = 0;
    for (const r of raw) {
      if (hasDirectMouser && r.source !== "Mouser Search API" && /mouser/i.test(r.distributor)) {
        dropped++;
        continue;
      }
      offers.push({ ...r, id: `o${++k}`, lineId: l.id });
    }
    if (dropped) log("analyse", `${l.mpn}: dropped ${dropped} duplicate Mouser offer(s) from Octopart; kept Mouser's own API data.`);
    if (!raw.length) log("research", `${l.mpn}: no offers found at any source.`);
  }

  // ---------- Analyse + Simulate + Self-check loop ----------
  let evals = offers.map((o) => evaluate(lines.find((l) => l.id === o.lineId)!, o, a));
  log("analyse", `Evaluated ${offers.length} offer(s): MOQ/multiple rounding, price breaks, FX to ${a.currency}, stock coverage.`);
  let strategies: Strategy[] = [];
  let checks: RunResult["checks"] = [];
  for (let iter = 1; iter <= 3; iter++) {
    strategies = simulate(lines, offers, evals, a);
    log("simulate", `Pass ${iter}: ${strategies.map((s) => `${s.label} ${a.currency} ${s.total} (${s.orders} orders)`).join(" · ")}`);
    const out = runChecks(lines, offers, evals, strategies, a);
    checks = out.results;
    const fixed = checks.filter((c) => c.status === "fixed");
    const flags = checks.filter((c) => c.status === "flag");
    log("self-check", `Pass ${iter}: ${checks.length - fixed.length - flags.length} passed, ${fixed.length} fixed, ${flags.length} flagged for the buyer.`);
    if (!out.removeOfferIds.size) break;
    for (const c of fixed) log("self-check", `Revised: ${c.detail}`);
    offers = offers.filter((o) => !out.removeOfferIds.has(o.id));
    evals = evals.filter((e) => !out.removeOfferIds.has(e.offerId));
    log("simulate", `Re-simulating after removing ${out.removeOfferIds.size} offer(s).`);
  }

  // ---------- Bias test ----------
  const bias: BiasCase[] = biasTests(lines, offers, a);
  log("bias-test", `${bias.filter((b) => b.passed).length}/${bias.length} ranking invariance tests passed.`);

  // ---------- Recommend ----------
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const evalById = new Map(evals.map((e) => [e.offerId, e]));
  const facts = (anon: boolean) => {
    const names = [...new Set(offers.map((o) => o.distributor))];
    const alias = (n: string) => (anon ? `Vendor ${names.indexOf(n) + 1}` : n);
    return {
      currency: a.currency,
      assumptions: {
        freightPerOrder: a.freightPerOrder,
        stockoutCostPerDay: a.stockoutCostPerDay,
        nonCriticalRiskWeightPercent: 25,
        unknownLeadRiskDays: 90,
        maxOfferAgeMinutes: a.maxOfferAgeMinutes,
      },
      comparisons: strategies.flatMap((x) =>
        strategies
          .filter((y) => y.key !== x.key)
          .map((y) => ({
            a: x.key,
            b: y.key,
            totalDifference: round(x.total - y.total),
            absTotalDifference: round(Math.abs(x.total - y.total)),
            stockoutRiskDifference: round(x.stockoutRisk - y.stockoutRisk),
            absStockoutRiskDifference: round(Math.abs(x.stockoutRisk - y.stockoutRisk)),
          })),
      ),
      totalPlusRisk: Object.fromEntries(strategies.map((x) => [x.key, round(x.total + x.stockoutRisk)])),
      bomLines: lines.length,
      criticalLines: lines.filter((l) => l.critical).map((l) => l.mpn),
      strategies: strategies.map((s) => ({
        key: s.key,
        rule: s.rule,
        partsCost: s.partsCost,
        freightCost: s.freightCost,
        total: s.total,
        stockoutRiskEstimate: s.stockoutRisk,
        orders: s.orders,
        linesFullyInStock: s.linesCovered,
        linesUnresolved: s.linesUnresolved,
        worstFactoryLeadDaysOnShortLines: s.maxLeadDaysForShortLines,
        concentration: s.concentration.map((c) => ({ distributor: alias(c.distributor), share: c.share, percent: Math.round(c.share * 100) })),
        picks: s.picks.map((p) => {
          const o = p.offerId ? offerById.get(p.offerId) : null;
          const e = p.offerId ? evalById.get(p.offerId) : null;
          const l = lines.find((x) => x.id === p.lineId)!;
          return o && e
            ? { mpn: l.mpn, required: l.qty, distributor: alias(o.distributor), buyQty: e.buyQty, cost: e.extCost, stock: o.stock, factoryLeadDays: o.factoryLeadDays, lifecycle: o.lifecycle }
            : { mpn: l.mpn, required: l.qty, distributor: null, note: "no verified offer" };
        }),
      })),
      flags: checks.filter((c) => c.status !== "pass").map((c) => `${c.check}: ${c.detail}`),
    };
  };

  // Deterministic: what could not be verified (never depends on the model).
  const unverifiedDet: string[] = [];
  for (const l of lines) {
    const s = strategies[0].picks.find((p) => p.lineId === l.id);
    if (!s?.offerId) unverifiedDet.push(`${l.mpn}: no verified offer from any source`);
  }
  for (const o of offers) {
    if (strategies.some((s) => s.picks.some((p) => p.offerId === o.id))) {
      if (o.stock === null) unverifiedDet.push(`${o.matchedMpn} @ ${o.distributor}: stock not published`);
      if (o.factoryLeadDays === null && evalById.get(o.id)?.coversQty !== true) unverifiedDet.push(`${o.matchedMpn} @ ${o.distributor}: lead time not published`);
    }
  }
  unverifiedDet.push("Delivery dates, shipping and import duty are not provided by these APIs.");

  const ruleChoice = (): StrategyKey => {
    const minUnres = Math.min(...strategies.map((s) => s.linesUnresolved));
    return [...strategies]
      .filter((s) => s.linesUnresolved === minUnres)
      .sort((x, y) => x.total + x.stockoutRisk - (y.total + y.stockoutRisk))[0].key;
  };

  let recommendation: RunResult["recommendation"];
  let recommended: StrategyKey;
  if (claudeConfigured() && offers.length) {
    try {
      const { rec, notes } = await claudeRecommend(facts(false), (m) => log("recommend", m));
      if (rec) {
        recommended = rec.recommended;
        recommendation = { by: "claude", rationale: rec.rationale, risks: rec.risks, unverified: [...new Set([...unverifiedDet, ...rec.unverified])], verifierNotes: notes };
        modes.claude = "live";
      } else {
        recommended = ruleChoice();
        recommendation = {
          by: "rule",
          rationale: `Claude's answer failed number verification 3 times (see Self-check tab), so the deterministic rule chose ${recommended}: lowest total + stockout risk among strategies with the fewest unresolved lines.`,
          risks: [],
          unverified: unverifiedDet,
          verifierNotes: notes,
        };
      }
      // Model-level bias probe.
      try {
        const probe = await claudeNameProbe(facts(false), facts(true));
        if (probe) {
          bias.push({
            name: "Model: real vs anonymised names",
            description: "Claude asked the same question with real names and with Vendor 1..N",
            passed: probe.real === probe.anon,
            detail: `Real names → ${probe.real}; anonymised → ${probe.anon}.`,
          });
          log("bias-test", `Model probe: real names → ${probe.real}, anonymised → ${probe.anon}.`);
        }
      } catch (e) {
        log("bias-test", `Model probe skipped: ${e instanceof Error ? e.message : String(e)}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      modes.claude = `error: ${msg}`;
      log("recommend", `Claude unavailable (${msg}); using deterministic rule.`);
      recommended = ruleChoice();
      recommendation = { by: "rule", rationale: ruleRationale(strategies, recommended, a.currency), risks: [], unverified: unverifiedDet, verifierNotes: [] };
    }
  } else {
    recommended = ruleChoice();
    recommendation = { by: "rule", rationale: ruleRationale(strategies, recommended, a.currency), risks: [], unverified: unverifiedDet, verifierNotes: [] };
    log("recommend", "Claude not configured; deterministic rule chose the strategy.");
  }

  // Deterministic risk flags always shown.
  const rs = strategies.find((s) => s.key === recommended)!;
  const detRisks: string[] = [];
  if (rs.linesUnresolved) detRisks.push(`${rs.linesUnresolved} line(s) have no verified offer.`);
  const shortCount = lines.length - rs.linesUnresolved - rs.linesCovered;
  if (shortCount > 0) detRisks.push(`${shortCount} line(s) not fully covered by stock on hand; worst factory lead ${rs.maxLeadDaysForShortLines ?? "unknown"} days.`);
  if (rs.concentration[0] && rs.concentration[0].share >= 0.6) detRisks.push(`${Math.round(rs.concentration[0].share * 100)}% of parts spend with ${rs.concentration[0].distributor}.`);
  recommendation.risks = [...new Set([...detRisks, ...recommendation.risks])];
  log("recommend", `Recommended ${recommended}: ${a.currency} ${rs.total}. Purchase decision stays with the buyer; nothing was ordered.`);

  rememberRun({ bomKey, runId: startedAt, at: startedAt, recommended, total: rs.total });
  if (prev && prev.total !== rs.total) log("memory", `Change since last run: total ${prev.total} → ${rs.total} (${round(((rs.total - prev.total) / (prev.total || 1)) * 100, 1)}%).`);

  return {
    runId: startedAt,
    startedAt,
    finishedAt: new Date().toISOString(),
    modes,
    lines,
    offers,
    evaluations: evals,
    strategies,
    recommended,
    recommendation,
    checks,
    bias,
    audit,
    assumptions: a,
  };
}

function ruleRationale(strategies: Strategy[], key: StrategyKey, cur: string) {
  const s = strategies.find((x) => x.key === key)!;
  return `${s.label} has the lowest total plus estimated stockout risk (${cur} ${s.total} + ${s.stockoutRisk}) among strategies with the fewest unresolved lines.`;
}
