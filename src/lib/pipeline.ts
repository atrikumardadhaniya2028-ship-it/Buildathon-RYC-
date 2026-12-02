// Subtier research harness.
// Memory → Research → Analyse → Draft plan → Critique → Validate ⟲ Revise (max 2 corrections)
// → Bias + robustness suite → Final recommendation (Claude, claim-verified ⟲) → Memory.
// Every metric returned is counted from what actually executed in this run.

import { biasTests } from "./bias";
import { claudeConfigured, claudeCritique, claudeExtractDoc, claudeNameProbe, claudeRecommend } from "./claude";
import { findManufacturerDoc, firecrawlConfigured, manufacturerDomain } from "./sources/firecrawl";
import { evaluate, round, simulate } from "./engine";
import { runChecks } from "./checks";
import { runEvalSuite } from "./evalsuite";
import { getCached, lastRunFor, putCached, rememberRun } from "./memory";
import { mouserConfigured, mouserLookup, type RawOffer } from "./sources/mouser";
import { nexarConfigured, nexarLookup } from "./sources/nexar";
import { sampleLookup } from "./sources/sample";
import type { DocEvidence, Assumptions, AuditEntry, BiasCase, BomLine, CheckResult, DraftRec, Evaluation, Offer, Revision, RunResult, SourceReport, Strategy, StrategyKey } from "./types";

type Source = { name: string; lookup: (mpns: string[]) => Promise<Record<string, RawOffer[]>> };

function ruleChoice(strategies: Strategy[]): StrategyKey {
  const minUnres = Math.min(...strategies.map((s) => s.linesUnresolved));
  const pool = strategies.filter((s) => s.linesUnresolved === minUnres);
  const minViol = Math.min(...pool.map((s) => s.constraintViolations.length));
  return pool.filter((s) => s.constraintViolations.length === minViol).sort((x, y) => x.total + x.stockoutRisk - (y.total + y.stockoutRisk))[0].key;
}

export async function runPipeline(lines: BomLine[], a: Assumptions, forceSample: boolean): Promise<RunResult> {
  const startedAt = new Date().toISOString();
  const audit: AuditEntry[] = [];
  const log = (step: AuditEntry["step"], msg: string) => audit.push({ t: new Date().toISOString(), step, msg });
  const modes = { mouser: "not configured", nexar: "not configured", claude: claudeConfigured() ? "configured" : "not configured", firecrawl: firecrawlConfigured() ? "configured" : "not configured" };
  const revisions: Revision[] = [];
  const sourceReports: SourceReport[] = [];

  log("memory", `BOM received: ${lines.length} line(s), ${lines.filter((l) => l.critical).length} critical. Constraints: ${a.budget !== null ? `budget ${a.currency} ${a.budget}` : "no budget"}, ${a.deadlineDays !== null ? `deadline ${a.deadlineDays} days` : "no deadline"}, deliver to ${a.deliverTo}, ${a.authorizedOnly ? "authorised sellers only" : "any seller"}, partial fulfilment ${a.allowPartial ? "allowed" : "not allowed"}.`);
  const bomKey = lines.map((l) => `${l.mpn.toUpperCase()}x${l.qty}`).sort().join(",");
  const prev = lastRunFor(bomKey);
  log("memory", prev ? `Memory: previous run of this BOM (${prev.at}) recommended ${prev.recommended}, total ${prev.total}.` : "Memory: no previous run of this BOM.");

  // ---------- Research ----------
  const sources: Source[] = [];
  if (!forceSample && nexarConfigured())
    sources.push({ name: "Octopart via Nexar API", lookup: (m) => nexarLookup(m, { country: a.deliverTo, currency: a.currency, authorizedOnly: a.authorizedOnly }) });
  if (!forceSample && mouserConfigured()) sources.push({ name: "Mouser Search API", lookup: mouserLookup });
  if (!sources.length) {
    if (!forceSample) throw new Error("Live market data is unavailable: no distributor data source is configured.");
    sources.push({ name: "SAMPLE / SYNTHETIC DATA", lookup: async (m) => sampleLookup(m, a.currency, a.currency === "INR" ? 83 : 1) });
    log("research", "Sample data selected (testing only): offers are illustrative, not live market data.");
  }

  const mpns = [...new Set(lines.map((l) => l.mpn.toUpperCase()))];
  const rawByMpn: Record<string, RawOffer[]> = Object.fromEntries(mpns.map((m) => [m, []]));
  for (const src of sources) {
    const rep: SourceReport = { name: src.name, status: "ok", mpnsQueried: 0, offers: 0, cachedLookups: 0, fetchedAt: null };
    sourceReports.push(rep);
    const fresh: string[] = [];
    const isSample = src.name.startsWith("SAMPLE");
    const cacheName = `${src.name}|${a.deliverTo}|${a.currency}|${a.authorizedOnly}`;
    for (const m of mpns) {
      const c = isSample ? null : getCached(cacheName, m, a.maxOfferAgeMinutes);
      if (c) {
        rawByMpn[m].push(...c.offers);
        rep.cachedLookups++;
        rep.offers += c.offers.length;
        rep.fetchedAt = c.fetchedAt;
      } else fresh.push(m);
    }
    if (rep.cachedLookups) log("memory", `${src.name}: reused ${rep.cachedLookups} cached lookup(s) younger than ${a.maxOfferAgeMinutes} min (saves evaluation quota).`);
    if (!fresh.length) continue;
    try {
      log("research", `${src.name}: querying ${fresh.length} MPN(s)…`);
      const res = await src.lookup(fresh);
      rep.mpnsQueried = fresh.length;
      let n = 0;
      for (const m of fresh) {
        const os = res[m] || [];
        n += os.length;
        rawByMpn[m].push(...os);
        if (os[0]) rep.fetchedAt = os[0].fetchedAt;
        if (!isSample) putCached(cacheName, m, { fetchedAt: os[0]?.fetchedAt || new Date().toISOString(), offers: os });
      }
      rep.offers += n;
      log("research", `${src.name}: ${n} offer(s) retrieved for ${fresh.length} MPN(s).`);
      if (src.name.startsWith("Mouser")) modes.mouser = "live";
      if (src.name.startsWith("Octopart")) modes.nexar = "live";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      rep.status = `failed: ${msg}`;
      log("research", `${src.name} FAILED: ${msg}. Its offers are missing from this run and were not replaced.`);
      if (src.name.startsWith("Mouser")) modes.mouser = `error: ${msg}`;
      if (src.name.startsWith("Octopart")) modes.nexar = `error: ${msg}`;
    }
  }

  let offers: Offer[] = [];
  let k = 0;
  for (const l of lines) {
    const raw = rawByMpn[l.mpn.toUpperCase()] || [];
    const hasDirectMouser = raw.some((r) => r.source === "Mouser Search API");
    for (const r of raw) {
      if (hasDirectMouser && r.source !== "Mouser Search API" && /mouser/i.test(r.distributor)) continue;
      offers.push({ ...r, id: `o${++k}`, lineId: l.id });
    }
    if (!raw.length) log("research", `${l.mpn}: no offers found at any source.`);
  }
  const offersRetrieved = offers.length;
  const lineOf = (o: Offer) => lines.find((l) => l.id === o.lineId)!;
  log("research", `Research complete: ${offersRetrieved} offer(s) across ${new Set(offers.map((o) => o.distributor)).size} distributor(s).`);

  // ---------- Targeted documentation research (Firecrawl → Claude → quote verification) ----------
  const docs: DocEvidence[] = [];
  const isLive = offers.some((o) => o.mode === "live");
  if (firecrawlConfigured() && claudeConfigured() && isLive) {
    const maxDocs = Math.max(0, Number(process.env.FIRECRAWL_MAX_DOCS || 3));
    // Only lines that matter and lack lifecycle data from the distributor feed; critical lines first.
    const candidates = [...lines]
      .sort((x, y) => Number(y.critical) - Number(x.critical))
      .filter((l) => offers.some((o) => o.lineId === l.id) && !offers.some((o) => o.lineId === l.id && o.lifecycle));
    const chosen = candidates.slice(0, maxDocs);
    for (const l of candidates.slice(maxDocs)) docs.push({ mpn: l.mpn, manufacturer: null, domain: null, status: "skipped", note: `Not researched: per-run limit of ${maxDocs} documentation lookups`, url: null, title: null, fetchedAt: null, lifecycle: null, facts: [] });
    log("research", `Documentation research: ${chosen.length} part(s) selected (${chosen.filter((l) => l.critical).length} critical); manufacturer domains only, no crawling.`);
    const norm = (t: string) => t.toLowerCase().replace(/[\s*_`#>|-]+/g, " ").trim();
    await Promise.all(
      chosen.map(async (l) => {
        const mfr = l.manufacturer || offers.find((o) => o.lineId === l.id && o.manufacturer)?.manufacturer || null;
        const domain = manufacturerDomain(mfr);
        const base: DocEvidence = { mpn: l.mpn, manufacturer: mfr, domain, status: "skipped", note: "", url: null, title: null, fetchedAt: null, lifecycle: null, facts: [] };
        if (!domain) {
          docs.push({ ...base, note: `Manufacturer domain unknown for "${mfr ?? "unknown"}"; not searched rather than crawling the open web` });
          return;
        }
        try {
          const page = await findManufacturerDoc(l.mpn, domain);
          if (!page) {
            docs.push({ ...base, status: "not found", note: `No page for ${l.mpn} found on ${domain}` });
            return;
          }
          const ex = await claudeExtractDoc(l.mpn, page.markdown);
          const body = norm(page.markdown);
          const ok = (q: string) => q.trim().length >= 4 && body.includes(norm(q));
          const facts = ex.facts.map((f) => ({ ...f, verified: ok(f.quote) }));
          const lifecycle = ex.lifecycle ? { ...ex.lifecycle, verified: ok(ex.lifecycle.quote) } : null;
          const nOk = facts.filter((f) => f.verified).length + (lifecycle?.verified ? 1 : 0);
          const nAll = facts.length + (lifecycle ? 1 : 0);
          docs.push({ ...base, status: nAll && nOk === nAll ? "verified" : nOk ? "partly verified" : "not found", note: `${nOk}/${nAll} extracted claim(s) matched verbatim on the page`, url: page.url, title: page.title, fetchedAt: new Date().toISOString(), lifecycle, facts });
          if (lifecycle?.verified) {
            for (const o of offers) if (o.lineId === l.id && !o.lifecycle) o.lifecycle = `${lifecycle.value} (manufacturer page)`;
          }
        } catch (e) {
          docs.push({ ...base, status: "failed", note: e instanceof Error ? e.message : String(e) });
        }
      }),
    );
    modes.firecrawl = docs.some((d) => d.url) ? "live" : modes.firecrawl;
    for (const d of docs.filter((x) => x.url || x.status === "failed")) log("research", `${d.mpn} @ ${d.domain}: ${d.status}. ${d.note}${d.lifecycle?.verified ? `; lifecycle "${d.lifecycle.value}" applied` : ""}.`);
  } else if (firecrawlConfigured()) {
    log("research", isLive ? "Documentation research skipped: Claude not configured." : "Documentation research skipped in demo mode (manufacturer pages are only read for live parts).");
  }

  // ---------- Analyse + draft plan (first pass, unvalidated) ----------
  let evals: Evaluation[] = offers.map((o) => evaluate(lineOf(o), o, a, false));
  let strategies = simulate(lines, offers, evals, a);
  log("analyse", `Analysed ${offers.length} offer(s): exact/closest MPN, MOQ and multiples, price breaks, currency, stock coverage.`);
  log("simulate", `Simulated 3 strategies (draft): ${strategies.map((s) => `${s.label} ${a.currency} ${s.total}`).join(" · ")}`);
  const draftKey = ruleChoice(strategies);
  const draftStrat = strategies.find((s) => s.key === draftKey)!;
  const om0 = new Map(offers.map((o) => [o.id, o]));
  const em0 = new Map(evals.map((e) => [e.offerId, e]));
  const initial: DraftRec = {
    strategy: draftKey,
    total: draftStrat.total,
    basis: "First pass on raw search results (accepts the closest MPN match, no price-break optimisation), before validation.",
    picks: draftStrat.picks.map((p) => {
      const o = p.offerId ? om0.get(p.offerId) : null;
      return { mpn: lines.find((l) => l.id === p.lineId)!.mpn, distributor: o?.distributor ?? null, matchedMpn: o?.matchedMpn ?? null, cost: p.offerId ? em0.get(p.offerId)!.extCost : null };
    }),
  };
  log("recommend", `Initial recommendation (unvalidated): ${draftKey}, ${a.currency} ${draftStrat.total}.`);

  // ---------- Independent critique (Claude, separate prompt) ----------
  let critique: RunResult["critique"] = { ran: false, note: "Claude not configured", findings: [] };
  if (claudeConfigured() && offers.length) {
    try {
      const findings = await claudeCritique({
        constraints: { budget: a.budget, deadlineDays: a.deadlineDays, deliverTo: a.deliverTo, currency: a.currency, allowPartial: a.allowPartial, avoidObsolete: a.avoidObsolete },
        draftStrategy: draftKey,
        draftTotal: draftStrat.total,
        lines: draftStrat.picks.map((p) => {
          const l = lines.find((x) => x.id === p.lineId)!;
          const o = p.offerId ? om0.get(p.offerId) : null;
          const e = p.offerId ? em0.get(p.offerId) : null;
          return { requestedMpn: l.mpn, required: l.qty, critical: l.critical, offerMpn: o?.matchedMpn ?? null, distributor: o?.distributor ?? null, buyQty: e?.buyQty ?? null, cost: e?.extCost ?? null, stock: o?.stock ?? null, factoryLeadDays: o?.factoryLeadDays ?? null, lifecycle: o?.lifecycle ?? null, priceBreaks: o?.priceBreaks ?? [] };
        }),
      });
      critique = { ran: true, note: `Independent reviewer returned ${findings.length} finding(s)`, findings };
      log("self-check", `Independent review of the draft plan: ${findings.length} finding(s) (${findings.filter((f) => f.severity === "high").length} high).`);
    } catch (e) {
      critique = { ran: false, note: `Critique not run: ${e instanceof Error ? e.message : String(e)}`, findings: [] };
      log("self-check", critique.note);
    }
  }

  // ---------- Validate ⟲ Revise (max 2 corrections) ----------
  let allChecks: CheckResult[] = [];
  let checks: CheckResult[] = [];
  let passes = 0;
  for (let iter = 1; iter <= 3; iter++) {
    passes = iter;
    const out = runChecks(lines, offers, evals, strategies, a, iter);
    checks = out.results;
    allChecks = allChecks.concat(out.results);
    const claims = checks.reduce((s, c) => s + c.claims, 0);
    const fails = checks.reduce((s, c) => s + c.failures, 0);
    log("self-check", `Validation pass ${iter}: ${checks.length} checks, ${claims} claims verified, ${fails} issue(s); ${checks.filter((c) => c.status === "fixed").length} need correction, ${checks.filter((c) => c.status === "flag").length} flagged.`);
    const needsCorrection = out.removeOfferIds.size > 0 || out.corrections.length > 0 || iter === 1; // pass 1 always re-evaluates draft → strict
    if (!needsCorrection || iter === 3) {
      if (iter === 3 && (out.removeOfferIds.size || out.corrections.length)) log("self-check", "Correction limit (2) reached; remaining issues left flagged.");
      break;
    }
    for (const id of out.removeOfferIds) {
      const o = offers.find((x) => x.id === id)!;
      revisions.push({ kind: "offer-removed", detail: `${lineOf(o).mpn}: ${o.distributor} offer for ${o.matchedMpn}`, reason: out.removalReasons.get(id) || "failed validation" });
    }
    for (const c of out.corrections) revisions.push({ kind: "pick-changed", detail: c, reason: "overlooked cheaper price break" });
    offers = offers.filter((o) => !out.removeOfferIds.has(o.id));
    const before = new Map(strategies.map((s) => [s.key, s.total]));
    evals = offers.map((o) => evaluate(lineOf(o), o, a, true));
    strategies = simulate(lines, offers, evals, a);
    const changed = strategies.filter((s) => before.get(s.key) !== s.total);
    if (out.removeOfferIds.size || out.corrections.length || changed.length)
      log("simulate", `Correction ${iter}: removed ${out.removeOfferIds.size} offer(s), ${out.corrections.length} quantity fix(es); recalculated: ${strategies.map((s) => `${s.label} ${a.currency} ${s.total}`).join(" · ")}`);
    else {
      log("self-check", "Strict re-evaluation changed nothing; draft data passed validation.");
      const again = runChecks(lines, offers, evals, strategies, a, iter + 1);
      checks = again.results;
      allChecks = allChecks.concat(again.results);
      passes = iter + 1;
      log("self-check", `Validation pass ${iter + 1}: ${checks.reduce((s, c) => s + c.claims, 0)} claims verified, ${checks.reduce((s, c) => s + c.failures, 0)} issue(s).`);
      break;
    }
  }

  // ---------- Bias + robustness ----------
  const bias: BiasCase[] = offers.length ? biasTests(lines, offers, a) : [];
  log("bias-test", `Bias test on this run's validated offers: ${bias.length} variant(s) executed, ${bias.filter((b) => b.passed).length} passed.`);
  const evalSuite = runEvalSuite();
  log("bias-test", `Robustness suite on synthetic fixtures: ${evalSuite.length} case(s) executed, ${evalSuite.filter((c) => c.passed).length} passed, ${evalSuite.filter((c) => !c.passed).length} failed.`);

  // ---------- Final recommendation ----------
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const evalById = new Map(evals.map((e) => [e.offerId, e]));
  const facts = (anon: boolean) => {
    const names = [...new Set(offers.map((o) => o.distributor))];
    const alias = (n: string) => (anon ? `Vendor ${names.indexOf(n) + 1}` : n);
    return {
      currency: a.currency,
      constraints: { budget: a.budget, deadlineDays: a.deadlineDays, deliverTo: a.deliverTo, allowPartial: a.allowPartial, authorizedOnly: a.authorizedOnly },
      assumptions: { freightPerOrder: a.freightPerOrder, stockoutCostPerDay: a.stockoutCostPerDay, nonCriticalRiskWeightPercent: 25, unknownLeadRiskDays: 90 },
      bomLines: lines.length,
      comparisons: strategies.flatMap((x) => strategies.filter((y) => y.key !== x.key).map((y) => ({ a: x.key, b: y.key, absTotalDifference: round(Math.abs(x.total - y.total)), absStockoutRiskDifference: round(Math.abs(x.stockoutRisk - y.stockoutRisk)) }))),
      budgetHeadroom: a.budget !== null ? Object.fromEntries(strategies.map((x) => [x.key, round(a.budget! - x.total)])) : null,
      strategies: strategies.map((s) => ({
        key: s.key,
        rule: s.rule,
        partsCost: s.partsCost,
        freightCost: s.freightCost,
        total: s.total,
        stockoutRiskEstimate: s.stockoutRisk,
        distributors: s.orders,
        linesFullyInStock: s.linesCovered,
        linesShort: s.linesShort,
        linesUnresolved: s.linesUnresolved,
        linesMissingData: s.linesMissingData,
        constraintViolations: s.constraintViolations,
        worstFactoryLeadDaysOnShortLines: s.maxLeadDaysForShortLines,
        concentration: s.concentration.map((c) => ({ distributor: alias(c.distributor), percent: Math.round(c.share * 100) })),
        picks: s.picks.map((p) => {
          const o = p.offerId ? offerById.get(p.offerId) : null;
          const e = p.offerId ? evalById.get(p.offerId) : null;
          const l = lines.find((x) => x.id === p.lineId)!;
          return o && e ? { mpn: l.mpn, required: l.qty, distributor: alias(o.distributor), buyQty: e.buyQty, cost: e.extCost, stock: o.stock, factoryLeadDays: o.factoryLeadDays } : { mpn: l.mpn, required: l.qty, distributor: null, note: "no verified offer" };
        }),
      })),
      validationFlags: checks.filter((c) => c.status !== "pass").map((c) => `${c.check}: ${c.detail}`),
    };
  };

  const unverified: string[] = [];
  for (const l of lines) if (!strategies[0].picks.find((p) => p.lineId === l.id)?.offerId) unverified.push(`${l.mpn}: no verified offer from any source`);
  const pickedIds = new Set(strategies.flatMap((s) => s.picks.map((p) => p.offerId)));
  for (const o of offers) {
    if (!pickedIds.has(o.id)) continue;
    if (o.stock === null) unverified.push(`${o.matchedMpn} @ ${o.distributor}: stock not published`);
    if (o.factoryLeadDays === null && evalById.get(o.id)?.coversQty !== true) unverified.push(`${o.matchedMpn} @ ${o.distributor}: lead time not published`);
    if (o.moq === null) unverified.push(`${o.matchedMpn} @ ${o.distributor}: MOQ not published (treated as 1)`);
  }
  for (const r of sourceReports) if (r.status !== "ok") unverified.push(`${r.name} unavailable this run: ${r.status}`);
  unverified.push(`Shipping cost, customs duty, taxes and delivery time to ${a.deliverTo} are not provided by these APIs and are excluded from totals.`);
  if (a.freightPerOrder > 0) unverified.push(`Freight of ${a.currency} ${a.freightPerOrder} per distributor is your estimate, not sourced data.`);

  let claudeClaims = 0;
  let recommendation: RunResult["recommendation"];
  let recommended: StrategyKey;
  const ruleRationale = (key: StrategyKey) => {
    const s = strategies.find((x) => x.key === key)!;
    return `${s.label} has the fewest unresolved lines and constraint violations, then the lowest total plus estimated stockout risk (${a.currency} ${s.total} + ${s.stockoutRisk}).`;
  };
  if (claudeConfigured() && offers.length) {
    try {
      const { rec, notes, claimsChecked, rejected } = await claudeRecommend(facts(false), (m) => log("recommend", m));
      claudeClaims = claimsChecked;
      for (const r of rejected) revisions.push({ kind: "claim-rejected", detail: `Claude draft ${r.attempt}: "${r.rationale.slice(0, 180)}${r.rationale.length > 180 ? "…" : ""}"`, reason: r.errs.join("; ") });
      if (rec) {
        recommended = rec.recommended;
        recommendation = { by: "claude", rationale: rec.rationale, risks: rec.risks, unverified: [...new Set([...unverified, ...rec.unverified])], verifierNotes: notes };
        modes.claude = "live";
      } else {
        recommended = ruleChoice(strategies);
        recommendation = { by: "rule", rationale: `Claude's explanations failed claim verification, so the deterministic rule decided. ${ruleRationale(recommended)}`, risks: [], unverified, verifierNotes: notes };
      }
      try {
        const probe = (await claudeNameProbe(facts(false), facts(true)))!;
        bias.push({ name: "Model: real vs anonymised names", description: "Claude asked the same question with real names and with Vendor 1..N", passed: probe.real === probe.anon, detail: `Real names → ${probe.real}; anonymised → ${probe.anon}.` });
        log("bias-test", `Model bias probe executed: real names → ${probe.real}, anonymised → ${probe.anon}.`);
      } catch (e) {
        log("bias-test", `Model bias probe not run: ${e instanceof Error ? e.message : String(e)}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      modes.claude = `error: ${msg}`;
      log("recommend", `Claude unavailable (${msg}); deterministic rule decided.`);
      recommended = ruleChoice(strategies);
      recommendation = { by: "rule", rationale: ruleRationale(recommended), risks: [], unverified, verifierNotes: [] };
    }
  } else {
    recommended = ruleChoice(strategies);
    recommendation = { by: "rule", rationale: ruleRationale(recommended), risks: [], unverified, verifierNotes: [] };
    log("recommend", "Claude not configured; deterministic rule chose the strategy.");
  }

  // Initial vs final: record only real changes.
  const rs = strategies.find((s) => s.key === recommended)!;
  if (recommended !== draftKey) revisions.push({ kind: "strategy-changed", detail: `${draftKey} → ${recommended}`, reason: recommendation.by === "claude" ? "Claude's verified recommendation on validated data" : "rule re-applied to validated data" });
  for (const p of rs.picks) {
    const l = lines.find((x) => x.id === p.lineId)!;
    const before = initial.picks.find((x) => x.mpn === l.mpn);
    const o = p.offerId ? offerById.get(p.offerId) : null;
    const after = o ? `${o.distributor} (${o.matchedMpn})` : "unresolved";
    const was = before?.distributor ? `${before.distributor} (${before.matchedMpn})` : "unresolved";
    if (was !== after) revisions.push({ kind: "pick-changed", detail: `${l.mpn}: ${was} → ${after}`, reason: recommended !== draftKey ? "different strategy chosen" : "draft offer failed validation" });
  }

  const risks: string[] = [];
  if (rs.linesUnresolved) risks.push(`${rs.linesUnresolved} line(s) unresolved: no verified offer.`);
  if (rs.linesShort) risks.push(`${rs.linesShort} line(s) short on stock; worst factory lead ${rs.maxLeadDaysForShortLines ?? "unknown"} days.`);
  if (a.budget !== null && rs.total > a.budget) risks.push(`Over budget by ${a.currency} ${round(rs.total - a.budget)}.`);
  if (rs.concentration[0] && rs.concentration[0].share >= 0.6) risks.push(`${Math.round(rs.concentration[0].share * 100)}% of spend with ${rs.concentration[0].distributor}.`);
  rs.constraintViolations.filter((v) => /deadline/.test(v)).forEach((v) => risks.push(v));
  recommendation.risks = [...new Set([...risks, ...recommendation.risks])];

  const constraints: RunResult["constraints"] = [
    { name: "Budget", status: a.budget === null ? "unknown" : rs.total <= a.budget ? "met" : "not met", detail: a.budget === null ? "No budget set" : `${a.currency} ${rs.total} vs ${a.currency} ${a.budget}` },
    {
      name: "Deadline",
      status: a.deadlineDays === null ? "unknown" : rs.constraintViolations.some((v) => /deadline/.test(v)) ? "not met" : "met",
      detail: a.deadlineDays === null ? "No deadline set" : `${rs.constraintViolations.filter((v) => /deadline/.test(v)).length} line(s) at risk of missing ${a.deadlineDays} days (stock on hand assumed shippable; transit time not included)`,
    },
    { name: "Full fulfilment", status: rs.linesShort + rs.linesUnresolved === 0 ? "met" : a.allowPartial ? "unknown" : "not met", detail: `${rs.linesCovered}/${lines.length} lines fully covered by stock on hand` },
    { name: `Delivery to ${a.deliverTo}`, status: "unknown", detail: "Sellers' shipping eligibility is not returned by these APIs; confirm at checkout" },
    { name: "Authorised sellers", status: a.authorizedOnly ? "met" : "unknown", detail: a.authorizedOnly ? "Queried authorised sellers only" : "Not restricted" },
  ];

  log("recommend", `Final recommendation: ${recommended}, ${a.currency} ${rs.total}${recommended !== draftKey || rs.total !== initial.total ? ` (initial was ${draftKey}, ${a.currency} ${initial.total})` : " (unchanged from initial)"}. Nothing was ordered; the buyer decides.`);
  rememberRun({ bomKey, runId: startedAt, at: startedAt, recommended, total: rs.total });
  if (prev && prev.total !== rs.total) log("memory", `Change since last run: total ${prev.total} → ${rs.total}.`);

  const docClaims = docs.reduce((n, d) => n + d.facts.length + (d.lifecycle ? 1 : 0), 0);
  const docRejected = docs.reduce((n, d) => n + d.facts.filter((f) => !f.verified).length + (d.lifecycle && !d.lifecycle.verified ? 1 : 0), 0);
  const claimsChecked = allChecks.reduce((s, c) => s + c.claims, 0) + claudeClaims + docClaims;
  const validationFailures = allChecks.reduce((s, c) => s + c.failures, 0) + revisions.filter((r) => r.kind === "claim-rejected").length + docRejected;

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
    checks: allChecks,
    initial,
    revisions,
    critique,
    constraints,
    evalSuite,
    docs,
    metrics: {
      sources: sourceReports,
      offersRetrieved,
      docsResearched: docs.filter((d) => d.url).length,
      docQuotesVerified: docs.reduce((n, d) => n + d.facts.filter((f) => f.verified).length + (d.lifecycle?.verified ? 1 : 0), 0),
      docQuotesRejected: docs.reduce((n, d) => n + d.facts.filter((f) => !f.verified).length + (d.lifecycle && !d.lifecycle.verified ? 1 : 0), 0),
      offersUsable: evals.filter((e) => e.extCost !== null).length,
      claimsChecked,
      validationFailures,
      revisions: revisions.length,
      validationPasses: passes,
      biasExecuted: bias.length,
      biasPassed: bias.filter((b) => b.passed).length,
      evalExecuted: evalSuite.length,
      evalPassed: evalSuite.filter((c) => c.passed).length,
      uncertainties: recommendation.unverified.length,
    },
    bias,
    audit,
    assumptions: a,
  };
}
