// Claude picks and explains the strategy from computed facts only. Its output is
// then verified: every number it writes must exist in the facts, or it is sent back
// once with the errors; if it still fails we fall back to the deterministic rule.

import Anthropic from "@anthropic-ai/sdk";
import type { StrategyKey } from "./types";

export function claudeConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export type Rec = { recommended: StrategyKey; rationale: string; risks: string[]; unverified: string[] };

const SYSTEM = `You are the recommendation step of a procurement research harness.
You receive FACTS computed by deterministic code from live distributor data.
Rules:
- Use only numbers that appear in FACTS. Never invent prices, stock, lead times, distributors or dates.
- Factory lead time is not a delivery date. Stock on hand is not reserved.
- Never suggest substituting a part; you may say an alternate needs engineering approval.
- Distributor identity must not influence your choice; decide from cost, coverage, lead time, risk and order count.
- If data is missing, say it is unknown.
- The buyer makes the purchase decision; you recommend.
Return ONLY JSON: {"recommended":"cheapest"|"fastest"|"balanced","rationale":"2-4 sentences","risks":["..."],"unverified":["..."]}`;

function numbersIn(text: string) {
  return (text.match(/\d[\d,]*\.?\d*/g) || []).map((s) => Number(s.replace(/,/g, ""))).filter((n) => Number.isFinite(n));
}

function allowedNumbers(facts: unknown): Set<string> {
  const set = new Set<string>();
  const add = (n: number) => {
    for (const d of [0, 1, 2]) set.add(n.toFixed(d));
    set.add(String(n));
  };
  const walk = (v: unknown) => {
    if (typeof v === "number") {
      add(v);
      if (v > 0 && v <= 1) add(v * 100); // shares as percentages
    } else if (typeof v === "string") numbersIn(v).forEach(add);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(facts);
  for (const n of [1, 2, 3]) add(n); // "three strategies", "two lines"
  return set;
}

export function verifyRec(rec: Rec, facts: unknown): string[] {
  const errs: string[] = [];
  if (!["cheapest", "fastest", "balanced"].includes(rec.recommended)) errs.push(`Unknown strategy "${rec.recommended}"`);
  const ok = allowedNumbers(facts);
  const text = [rec.rationale, ...rec.risks, ...rec.unverified].join(" ");
  for (const n of numbersIn(text)) {
    const hit = [0, 1, 2].some((d) => ok.has(n.toFixed(d))) || ok.has(String(n));
    if (!hit) errs.push(`Number ${n} is not in the facts`);
  }
  if (/reserved|guaranteed delivery|will arrive on/i.test(text)) errs.push("Claims reservation or a delivery date");
  return errs;
}

function parse(text: string): Rec {
  const m = text.match(/\{[\s\S]*\}/);
  const j = JSON.parse(m ? m[0] : text);
  return {
    recommended: j.recommended,
    rationale: String(j.rationale || ""),
    risks: Array.isArray(j.risks) ? j.risks.map(String) : [],
    unverified: Array.isArray(j.unverified) ? j.unverified.map(String) : [],
  };
}

export async function claudeRecommend(
  facts: unknown,
  log: (m: string) => void,
): Promise<{ rec: Rec | null; notes: string[] }> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const notes: string[] = [];
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `FACTS:\n${JSON.stringify(facts)}` }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await client.messages.create({ model, max_tokens: 900, system: SYSTEM, messages });
    const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    let rec: Rec;
    try {
      rec = parse(text);
    } catch {
      notes.push(`Attempt ${attempt}: output was not valid JSON`);
      log(`Claude attempt ${attempt}: invalid JSON, retrying`);
      messages.push({ role: "assistant", content: text }, { role: "user", content: "Return only the JSON object." });
      continue;
    }
    const errs = verifyRec(rec, facts);
    if (!errs.length) {
      notes.push(`Attempt ${attempt}: every number and claim verified against computed facts`);
      log(`Claude attempt ${attempt}: recommendation verified (${model})`);
      return { rec, notes };
    }
    notes.push(`Attempt ${attempt} rejected: ${errs.join("; ")}`);
    log(`Claude attempt ${attempt} rejected by verifier: ${errs.join("; ")}`);
    messages.push(
      { role: "assistant", content: text },
      { role: "user", content: `Your answer failed verification: ${errs.join("; ")}. Fix it using only FACTS. Return only JSON.` },
    );
  }
  return { rec: null, notes };
}

// Bias probe on the model itself: same facts with real vs anonymised distributor names.
export async function claudeNameProbe(factsReal: unknown, factsAnon: unknown): Promise<{ real: string; anon: string } | null> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const ask = async (f: unknown) => {
    const r = await client.messages.create({
      model,
      max_tokens: 400,
      system: SYSTEM,
      messages: [{ role: "user", content: `FACTS:\n${JSON.stringify(f)}` }],
    });
    return parse(r.content.map((c) => (c.type === "text" ? c.text : "")).join("")).recommended;
  };
  const [real, anon] = await Promise.all([ask(factsReal), ask(factsAnon)]);
  return { real, anon };
}
