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
- Copy numbers exactly as they appear in FACTS. Do not do arithmetic or round; if you need a difference, use FACTS.comparisons. Prefer words over numbers when unsure.
- Never invent prices, stock, lead times, distributors or dates.
- Factory lead time is not a delivery date. Stock on hand is not reserved.
- Never suggest substituting a part; you may say an alternate needs engineering approval.
- Distributor identity must not influence your choice; decide from cost, coverage, lead time, risk and order count.
- If data is missing, say it is unknown.
- The buyer makes the purchase decision; you recommend.
Submit your answer with the submit_recommendation tool.`;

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

export function verifyRec(rec: Rec, facts: unknown): { errs: string[]; checked: number } {
  const errs: string[] = [];
  let checked = 1;
  if (!["cheapest", "fastest", "balanced"].includes(rec.recommended)) errs.push(`Unknown strategy "${rec.recommended}"`);
  const ok = allowedNumbers(facts);
  const text = [rec.rationale, ...rec.risks, ...rec.unverified].join(" ");
  const nums = [...ok].map(Number).filter((x) => Number.isFinite(x));
  // Ignore digits that are part of a part number or identifier (e.g. STM32F103C8T6, Vendor 2).
  const prose = text.replace(/[A-Za-z0-9\-\/.]*[A-Za-z][A-Za-z0-9\-\/.]*\d[A-Za-z0-9\-\/.]*|\b\d+[A-Za-z][\w\-\/.]*/g, " ").replace(/Vendor \d+/g, " ");
  for (const n of numbersIn(prose)) {
    checked++;
    const hit =
      [0, 1, 2].some((d) => ok.has(n.toFixed(d))) ||
      ok.has(String(n)) ||
      nums.some((x) => Math.abs(x - n) <= Math.max(0.01, Math.abs(x) * 0.0005));
    if (!hit) errs.push(`Number ${n} is not in the facts`);
  }
  checked++;
  if (/(is|are|been) reserved|guaranteed delivery|will arrive on/i.test(text)) errs.push("Claims reservation or a delivery date");
  return { errs, checked };
}


// This model does not accept forced tool_choice, so we offer the tool with "auto",
// instruct it to call the tool, and fall back to parsing a JSON object from text.
async function structured(
  client: Anthropic,
  args: { model: string; max_tokens: number; system: string; messages: Anthropic.MessageParam[]; tool: Anthropic.Tool },
): Promise<{ id: string | null; input: Record<string, unknown>; content: Anthropic.ContentBlock[] }> {
  const res = await client.messages.create({
    model: args.model,
    max_tokens: args.max_tokens,
    system: `${args.system}\n\nYou must respond by calling the ${args.tool.name} tool exactly once.`,
    messages: args.messages,
    tools: [args.tool],
    tool_choice: { type: "auto" },
  });
  const b = res.content.find((c) => c.type === "tool_use");
  if (b && b.type === "tool_use") return { id: b.id, input: b.input as Record<string, unknown>, content: res.content };
  const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`no structured output (stop: ${res.stop_reason})`);
  return { id: null, input: JSON.parse(m[0]), content: res.content };
}

const TOOL: Anthropic.Tool = {
  name: "submit_recommendation",
  description: "Submit the sourcing recommendation.",
  input_schema: {
    type: "object",
    properties: {
      recommended: { type: "string", enum: ["cheapest", "fastest", "balanced"] },
      rationale: { type: "string", description: "2-4 sentences" },
      risks: { type: "array", items: { type: "string" } },
      unverified: { type: "array", items: { type: "string" } },
    },
    required: ["recommended", "rationale", "risks", "unverified"],
  },
};

async function ask(client: Anthropic, model: string, messages: Anthropic.MessageParam[]) {
  return structured(client, { model, max_tokens: 2000, system: SYSTEM, messages, tool: TOOL });
}

function toRec(j: Record<string, unknown>): Rec {
  return {
    recommended: j.recommended as StrategyKey,
    rationale: String(j.rationale || ""),
    risks: Array.isArray(j.risks) ? j.risks.map(String) : [],
    unverified: Array.isArray(j.unverified) ? j.unverified.map(String) : [],
  };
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
): Promise<{ rec: Rec | null; notes: string[]; claimsChecked: number; rejected: { attempt: number; errs: string[]; rationale: string }[] }> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const notes: string[] = [];
  let claimsChecked = 0;
  const rejected: { attempt: number; errs: string[]; rationale: string }[] = [];
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `FACTS:\n${JSON.stringify(facts)}` }];
  for (let attempt = 1; attempt <= 3; attempt++) {
    let out;
    try {
      out = await ask(client, model, messages);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      notes.push(`Attempt ${attempt}: ${m}`);
      log(`Claude attempt ${attempt}: ${m}`);
      continue;
    }
    const rec = toRec(out.input);
    const v = verifyRec(rec, facts);
    const errs = v.errs;
    claimsChecked += v.checked;
    if (!errs.length) {
      notes.push(`Attempt ${attempt}: every number and claim verified against computed facts`);
      log(`Claude attempt ${attempt}: recommendation verified (${model})`);
      return { rec, notes, claimsChecked, rejected };
    }
    notes.push(`Attempt ${attempt} rejected: ${errs.join("; ")}`);
    rejected.push({ attempt, errs, rationale: rec.rationale });
    log(`Claude attempt ${attempt} rejected by verifier: ${errs.join("; ")}`);
    const feedback = `Failed verification: ${errs.join("; ")}. Resubmit using only numbers copied from FACTS.`;
    messages.push(
      { role: "assistant", content: out.content },
      out.id ? { role: "user", content: [{ type: "tool_result", tool_use_id: out.id, is_error: true, content: feedback }] } : { role: "user", content: feedback },
    );
  }
  return { rec: null, notes, claimsChecked, rejected };
}

// Bias probe on the model itself: same facts with real vs anonymised distributor names.
export async function claudeNameProbe(factsReal: unknown, factsAnon: unknown): Promise<{ real: string; anon: string } | null> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const one = async (f: unknown) =>
    toRec((await ask(client, model, [{ role: "user", content: `FACTS:\n${JSON.stringify(f)}` }])).input).recommended;
  const [real, anon] = await Promise.all([one(factsReal), one(factsAnon)]);
  return { real, anon };
}

// Independent critique of the DRAFT plan, run before validation results are applied.
// Separate prompt from the recommender; it can only raise questions, never change numbers.
export type Critique = { mpn: string | null; issue: string; severity: "high" | "medium" | "low" };

const CRITIC = `You are an independent procurement reviewer. You receive a DRAFT sourcing plan built from raw search results and the buyer's constraints.
Find oversights: wrong-part risk, stock below required quantity, ignored price breaks, lifecycle risk, deadline or budget problems, missing delivery data, supplier concentration, unsupported assumptions.
Only reference facts present in the input. Do not invent prices, stock or dates. Do not propose substitute part numbers.
Submit at most 8 findings with the submit_critique tool.`;

export async function claudeCritique(draft: unknown): Promise<Critique[]> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const out = await structured(client, {
    model,
    max_tokens: 1500,
    system: CRITIC,
    messages: [{ role: "user", content: `DRAFT:\n${JSON.stringify(draft)}` }],
    tool: {
      name: "submit_critique",
      description: "Submit review findings.",
      input_schema: {
        type: "object",
        properties: {
          findings: {
            type: "array",
            items: {
              type: "object",
              properties: { mpn: { type: ["string", "null"] }, issue: { type: "string" }, severity: { type: "string", enum: ["high", "medium", "low"] } },
              required: ["issue", "severity"],
            },
          },
        },
        required: ["findings"],
      },
    },
  });
  const f = (out.input as { findings?: Critique[] }).findings || [];
  return f.slice(0, 8).map((x) => ({ mpn: x.mpn ?? null, issue: String(x.issue), severity: x.severity }));
}

// Extract facts from ONE manufacturer page. Every fact must carry a verbatim quote;
// the harness then checks each quote is actually present in the page.
export type DocExtract = { lifecycle: { value: string; quote: string } | null; facts: { fact: string; quote: string }[] };

export async function claudeExtractDoc(mpn: string, markdown: string): Promise<DocExtract> {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const out = await structured(client, {
    model,
    max_tokens: 1200,
    system: `You read one manufacturer web page for part ${mpn}. Report only what the page states about THIS part: lifecycle/production status (e.g. Active, NRND, Obsolete, EOL) and up to 4 procurement-relevant facts (packaging, operating temperature, qualification such as AEC-Q100, RoHS, recommended replacement). Each item must include a short verbatim quote copied exactly from the page. If the page does not state something, omit it. Never infer.`,
    messages: [{ role: "user", content: markdown.slice(0, 18000) }],
    tool: {
      name: "submit_doc_facts",
      description: "Submit facts found on the page.",
      input_schema: {
        type: "object",
        properties: {
          lifecycle: { type: ["object", "null"], properties: { value: { type: "string" }, quote: { type: "string" } } },
          facts: { type: "array", items: { type: "object", properties: { fact: { type: "string" }, quote: { type: "string" } }, required: ["fact", "quote"] } },
        },
        required: ["facts"],
      },
    },
  });
  const i = out.input as Partial<DocExtract>;
  return {
    lifecycle: i.lifecycle && i.lifecycle.value ? { value: String(i.lifecycle.value), quote: String(i.lifecycle.quote || "") } : null,
    facts: (i.facts || []).slice(0, 4).map((f) => ({ fact: String(f.fact), quote: String(f.quote) })),
  };
}
