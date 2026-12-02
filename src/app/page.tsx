"use client";

import Papa from "papaparse";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { Offer, RunResult, Strategy } from "@/lib/types";

type InLine = { mpn: string; manufacturer?: string; description?: string; qty: number; critical: boolean };
type Screen = "home" | "bom" | "constraints" | "run" | "summary" | "plan" | "strategies" | "evidence" | "verification" | "bias" | "audit";

const pick = (row: Record<string, unknown>, keys: string[]) => {
  for (const k of Object.keys(row)) {
    const n = k.toLowerCase().replace(/[^a-z]/g, "");
    if (keys.includes(n)) return row[k] == null ? undefined : String(row[k]);
  }
  return undefined;
};
function parseRows(rows: Record<string, unknown>[]): InLine[] {
  return rows
    .map((r) => ({
      mpn: (pick(r, ["mpn", "partnumber", "manufacturerpartnumber", "mfrpartnumber", "mfrpn", "pn", "part"]) || "").trim(),
      manufacturer: pick(r, ["manufacturer", "mfr", "mfg", "brand"]),
      description: pick(r, ["description", "desc", "value", "specs", "specifications"]),
      qty: Number(String(pick(r, ["qty", "quantity", "requiredqty", "count"]) || "").replace(/,/g, "")),
      critical: /^(y|yes|true|1|critical)$/i.test(String(pick(r, ["critical", "priority"]) || "").trim()),
    }))
    .filter((l) => l.mpn && l.qty > 0);
}
const sym = (cur: string) => (cur === "INR" ? "₹" : cur === "USD" ? "$" : cur === "EUR" ? "€" : cur + " ");
const fmt = (n: number | null | undefined, cur: string, d = 2) =>
  n === null || n === undefined ? "unknown" : `${sym(cur)}${n.toLocaleString(cur === "INR" ? "en-IN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const num = (n: number | null | undefined, suffix = "") => (n === null || n === undefined ? <span className="text-amber-700">unknown</span> : `${n.toLocaleString()}${suffix}`);
const time = (iso: string) => new Date(iso).toLocaleTimeString();
const cls = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const sLabel = (k: string) => k[0].toUpperCase() + k.slice(1);

function Panel({ title, sub, right, children, className }: { title?: string; sub?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cls("rounded-xl border border-slate-200 bg-white", className)}>
      {title && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div>
            <h3 className="text-[13px] font-semibold text-slate-900">{title}</h3>
            {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
          </div>
          {right}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}
function Stat({ label, value, note, tone }: { label: string; value: React.ReactNode; note?: string; tone?: "bad" | "good" | "warn" }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={cls("mt-1 text-xl font-semibold tabular-nums", tone === "bad" ? "text-red-600" : tone === "good" ? "text-emerald-700" : tone === "warn" ? "text-amber-700" : "text-slate-900")}>{value}</p>
      {note && <p className="mt-0.5 truncate text-[11px] text-slate-500">{note}</p>}
    </div>
  );
}
type Tone = "green" | "amber" | "red" | "blue" | "slate" | "violet";
function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const t = {
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    red: "bg-red-50 text-red-700 ring-red-200",
    blue: "bg-sky-50 text-sky-700 ring-sky-200",
    slate: "bg-slate-100 text-slate-700 ring-slate-200",
    violet: "bg-violet-50 text-violet-700 ring-violet-200",
  }[tone];
  return <span className={cls("inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset", t)}>{children}</span>;
}
function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={cls("whitespace-nowrap border-b border-slate-200 bg-white px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-slate-500", right ? "text-right" : "text-left")}>{children}</th>;
}
function Td({ children, right, className, colSpan }: { children: React.ReactNode; right?: boolean; className?: string; colSpan?: number }) {
  return (
    <td colSpan={colSpan} className={cls("border-b border-slate-100 px-3 py-2.5 align-top", right && "text-right tabular-nums", className)}>
      {children}
    </td>
  );
}
const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-50";
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}
function Toggle({ on, set, label, hint }: { on: boolean; set: (b: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" onClick={() => set(!on)} className="flex w-full items-start gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-left hover:bg-slate-50">
      <span className={cls("mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", on ? "bg-indigo-600" : "bg-slate-300")}>
        <span className={cls("h-4 w-4 rounded-full bg-white shadow transition", on && "translate-x-4")} />
      </span>
      <span>
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {hint && <span className="block text-[11px] text-slate-500">{hint}</span>}
      </span>
    </button>
  );
}
const btn = "rounded-lg bg-[#0b1f44] px-4 py-2 text-sm font-medium text-white hover:bg-[#14306a] disabled:cursor-not-allowed disabled:opacity-40";
const btn2 = "rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40";

function PageHead({ step, title, sub, right }: { step?: string; title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {step && <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">{step}</p>}
        <h1 className="mt-1 text-[22px] font-semibold tracking-tight text-[#0b1f44]">{title}</h1>
        {sub && <p className="mt-1 max-w-2xl text-sm text-slate-600">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

const STAGES = [
  ["Market research", "Live offers from authorised distributors"],
  ["Manufacturer documentation", "Datasheets and product pages for key parts"],
  ["Analysis", "MOQ, multiples, price breaks, currency, stock"],
  ["Strategy simulation", "Cheapest, fastest and balanced plans"],
  ["Independent review", "Second opinion on the draft plan"],
  ["Validation & correction", "Every figure re-checked; plan revised if needed"],
  ["Fairness & robustness", "Supplier-neutral ranking and edge-case tests"],
  ["Recommendation", "Explained, with every number traced to source"],
];

type Cfg = { budget: string; deadline: string; country: string; currency: string; authorizedOnly: boolean; allowPartial: boolean; avoidObsolete: boolean; freight: string; stockout: string; usdRate: string; maxAge: string };

export default function App() {
  const [status, setStatus] = useState<{ mouser: boolean; nexar: boolean; claude: boolean; firecrawl?: boolean } | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [lines, setLines] = useState<InLine[]>([]);
  const [manual, setManual] = useState({ mpn: "", qty: "", critical: false });
  const [c, setC] = useState<Cfg>({ budget: "", deadline: "21", country: "IN", currency: "INR", authorizedOnly: true, allowPartial: false, avoidObsolete: true, freight: "0", stockout: "500", usdRate: "", maxAge: "30" });
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<RunResult | null>(null);

  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then(setStatus).catch(() => setStatus(null));
  }, []);
  const live = Boolean(status?.nexar || status?.mouser);

  const onFile = async (f: File) => {
    setErr(null);
    try {
      let rows: Record<string, unknown>[] = [];
      if (/\.(xlsx|xls)$/i.test(f.name)) {
        const XLSX = await import("xlsx");
        const wb = XLSX.read(await f.arrayBuffer());
        rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
      } else rows = Papa.parse<Record<string, string>>(await f.text(), { header: true, skipEmptyLines: true }).data;
      const ls = parseRows(rows);
      if (!ls.length) setErr("No MPN and quantity columns found. Use headers like 'MPN' and 'Qty'.");
      else setLines(ls);
    } catch (e) {
      setErr(`Could not read file: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const loadSample = async () => {
    const t = await (await fetch("/sample-bom.csv")).text();
    setLines(parseRows(Papa.parse<Record<string, string>>(t, { header: true, skipEmptyLines: true }).data));
  };

  const run = async () => {
    setBusy(true);
    setErr(null);
    setStage(0);
    const timer = setInterval(() => setStage((s) => Math.min(s + 1, STAGES.length - 1)), 1500);
    try {
      const fx: Record<string, number> = {};
      if (Number(c.usdRate) > 0 && c.currency !== "USD") fx.USD = Number(c.usdRate);
      const r = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines,
          assumptions: { currency: c.currency, budget: c.budget, deadlineDays: c.deadline, deliverTo: c.country, authorizedOnly: c.authorizedOnly, allowPartial: c.allowPartial, avoidObsolete: c.avoidObsolete, freightPerOrder: c.freight, stockoutCostPerDay: c.stockout, maxOfferAgeMinutes: c.maxAge, fxToDisplay: fx },
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRes(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(timer);
      setBusy(false);
    }
  };

  const nav: { id: Screen; label: string; group: string; disabled?: boolean; count?: string }[] = [
    { id: "home", label: "Overview", group: "Subtier" },
    { id: "bom", label: "Bill of materials", group: "Setup", count: lines.length ? String(lines.length) : undefined },
    { id: "constraints", label: "Constraints", group: "Setup" },
    { id: "run", label: "Run analysis", group: "Setup" },
    { id: "summary", label: "Executive summary", group: "Decision", disabled: !res },
    { id: "plan", label: "Sourcing plan", group: "Decision", disabled: !res },
    { id: "strategies", label: "Strategy comparison", group: "Decision", disabled: !res },
    { id: "evidence", label: "Sources & offers", group: "Evidence", disabled: !res, count: res ? String(res.metrics.offersRetrieved) : undefined },
    { id: "verification", label: "Verification", group: "Evaluation", disabled: !res, count: res ? String(res.metrics.validationFailures) : undefined },
    { id: "bias", label: "Fairness & robustness", group: "Evaluation", disabled: !res, count: res ? `${res.metrics.biasPassed + res.metrics.evalPassed}/${res.metrics.biasExecuted + res.metrics.evalExecuted}` : undefined },
    { id: "audit", label: "Audit trail", group: "Evaluation", disabled: !res, count: res ? String(res.audit.length) : undefined },
  ];
  const isSample = res?.offers.some((o) => o.mode === "sample") || (res && res.metrics.sources.some((s) => s.name.startsWith("SAMPLE")));

  return (
    <div className="flex min-h-screen bg-[#f7f8fa] text-slate-900">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2.5 border-b border-slate-100 px-5 py-4">
          <div className="grid h-7 w-7 place-items-center rounded-md bg-[#0b1f44] text-[13px] font-bold text-white">S</div>
          <div>
            <p className="text-sm font-semibold leading-tight">Subtier</p>
            <p className="text-[11px] leading-tight text-slate-500">Procurement intelligence</p>
          </div>
        </div>
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {["Subtier", "Setup", "Decision", "Evidence", "Evaluation"].map((g) => (
            <div key={g}>
              <p className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{g}</p>
              {nav
                .filter((n) => n.group === g)
                .map((n) => (
                  <button
                    key={n.id}
                    disabled={n.disabled}
                    onClick={() => setScreen(n.id)}
                    className={cls("flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[13px]", screen === n.id ? "bg-indigo-50 font-medium text-indigo-700" : "text-slate-700 hover:bg-slate-50", n.disabled && "cursor-not-allowed opacity-40 hover:bg-transparent")}
                  >
                    {n.label}
                    {n.count && <span className="rounded bg-slate-100 px-1.5 text-[10px] font-medium text-slate-600">{n.count}</span>}
                  </button>
                ))}
            </div>
          ))}
        </nav>
      </aside>

      <main className="min-w-0 flex-1">
        <div className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 md:hidden">
          {nav.map((n) => (
            <button key={n.id} disabled={n.disabled} onClick={() => setScreen(n.id)} className={cls("whitespace-nowrap rounded px-2 py-1 text-xs", screen === n.id ? "bg-indigo-50 text-indigo-700" : "text-slate-600", n.disabled && "opacity-40")}>
              {n.label}
            </button>
          ))}
        </div>
        {isSample && !["home", "bom", "constraints"].includes(screen) && (
          <div className="border-b border-amber-200 bg-amber-50 px-8 py-2 text-xs font-medium text-amber-900">Sample data · distributors, prices and stock in this analysis are illustrative and must not be used for purchasing.</div>
        )}
        <div className="mx-auto max-w-6xl px-6 py-7 lg:px-8">
          {screen === "home" && <HomeScreen start={() => setScreen("bom")} />}
          {screen === "bom" && <BomScreen lines={lines} setLines={setLines} onFile={onFile} loadSample={loadSample} manual={manual} setManual={setManual} err={err} next={() => setScreen("constraints")} />}
          {screen === "constraints" && <ConstraintsScreen c={c} setC={setC} back={() => setScreen("bom")} next={() => setScreen("run")} />}
          {screen === "run" && <RunScreen lines={lines.length} c={c} live={live} mouser={Boolean(status?.mouser)} busy={busy} stage={stage} err={err} run={run} res={res} open={() => setScreen("summary")} />}
          {res && screen === "summary" && <SummaryScreen res={res} go={setScreen} />}
          {res && screen === "plan" && <PlanScreen res={res} />}
          {res && screen === "strategies" && <StrategiesScreen res={res} />}
          {res && screen === "evidence" && <EvidenceScreen res={res} />}
          {res && screen === "verification" && <VerificationScreen res={res} />}
          {res && screen === "bias" && <BiasScreen res={res} />}
          {res && screen === "audit" && <AuditScreen res={res} />}
        </div>
      </main>
    </div>
  );
}

function BomScreen(p: {
  lines: InLine[];
  setLines: React.Dispatch<React.SetStateAction<InLine[]>>;
  onFile: (f: File) => void;
  loadSample: () => void;
  manual: { mpn: string; qty: string; critical: boolean };
  setManual: (m: { mpn: string; qty: string; critical: boolean }) => void;
  err: string | null;
  next: () => void;
}) {
  const { lines, setLines } = p;
  const upd = (i: number, patch: Partial<InLine>) => setLines((x) => x.map((y, j) => (j === i ? { ...y, ...patch } : y)));
  return (
    <>
      <PageHead step="Step 1 of 3" title="Bill of materials" sub="Upload a CSV or Excel BOM, or add parts by hand. Only manufacturer part number and quantity are required. Review and edit every line before research starts." right={<button className={btn} disabled={!lines.length} onClick={p.next}>Continue to constraints →</button>} />
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Import" sub="CSV, XLSX or XLS">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center hover:border-indigo-400 hover:bg-indigo-50/40">
            <span className="text-sm font-medium text-slate-800">Choose a BOM file</span>
            <span className="mt-1 text-xs text-slate-500">Columns: MPN, Qty · optional Manufacturer, Description, Critical</span>
            <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && p.onFile(e.target.files[0])} />
          </label>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <p className="mb-2 text-xs font-medium text-slate-700">Add a part manually</p>
            <div className="flex gap-2">
              <input placeholder="MPN" value={p.manual.mpn} onChange={(e) => p.setManual({ ...p.manual, mpn: e.target.value })} className={cls(inputCls, "font-mono")} />
              <input placeholder="Qty" value={p.manual.qty} onChange={(e) => p.setManual({ ...p.manual, qty: e.target.value })} className={cls(inputCls, "w-24")} />
            </div>
            <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={p.manual.critical} onChange={(e) => p.setManual({ ...p.manual, critical: e.target.checked })} /> Critical part
            </label>
            <button
              className={cls(btn2, "mt-2 w-full")}
              onClick={() => {
                if (!p.manual.mpn.trim() || !(Number(p.manual.qty) > 0)) return;
                setLines((x) => [...x, { mpn: p.manual.mpn.trim(), qty: Number(p.manual.qty), critical: p.manual.critical }]);
                p.setManual({ mpn: "", qty: "", critical: false });
              }}
            >
              Add line
            </button>
          </div>
          {p.err && <p className="mt-3 rounded-md bg-red-50 p-2 text-xs text-red-700">{p.err}</p>}
        </Panel>
        <Panel title={`Parsed BOM · ${lines.length} line${lines.length === 1 ? "" : "s"}`} sub="Edit any cell. Critical lines carry the full stockout cost in the balanced strategy." className="lg:col-span-2">
          {!lines.length ? (
            <p className="py-16 text-center text-sm text-slate-500">No lines yet. Import a BOM file or add parts manually.</p>
          ) : (
            <div className="-mx-5 -mb-5 max-h-[520px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0">
                  <tr>
                    <Th>#</Th>
                    <Th>MPN</Th>
                    <Th>Manufacturer</Th>
                    <Th>Description</Th>
                    <Th right>Qty</Th>
                    <Th>Critical</Th>
                    <Th> </Th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i}>
                      <Td className="text-slate-400">{i + 1}</Td>
                      <Td>
                        <input value={l.mpn} onChange={(e) => upd(i, { mpn: e.target.value })} className="w-full rounded border border-transparent px-1 font-mono text-[13px] hover:border-slate-200 focus:border-indigo-400 focus:outline-none" />
                      </Td>
                      <Td className="text-slate-600">{l.manufacturer || "–"}</Td>
                      <Td className="max-w-[220px] truncate text-slate-600">{l.description || "–"}</Td>
                      <Td right>
                        <input type="number" min={1} value={l.qty} onChange={(e) => upd(i, { qty: Number(e.target.value) })} className="w-20 rounded border border-slate-200 px-1.5 py-0.5 text-right" />
                      </Td>
                      <Td>
                        <input type="checkbox" checked={l.critical} onChange={(e) => upd(i, { critical: e.target.checked })} />
                      </Td>
                      <Td>
                        <button onClick={() => setLines((x) => x.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600" aria-label="Remove">
                          ✕
                        </button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}

function ConstraintsScreen({ c, setC, back, next }: { c: Cfg; setC: (c: Cfg) => void; back: () => void; next: () => void }) {
  return (
    <>
      <PageHead
        step="Step 2 of 3"
        title="Procurement constraints"
        sub="Subtier plans against these and reports any violation."
        right={
          <div className="flex gap-2">
            <button className={btn2} onClick={back}>
              ← Back
            </button>
            <button className={btn} onClick={next}>
              Continue →
            </button>
          </div>
        }
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Commercial" sub="Budget, timing and delivery">
          <div className="grid grid-cols-2 gap-4">
            <Field label={`Total budget (${c.currency})`} hint="Blank = no budget">
              <input className={inputCls} value={c.budget} onChange={(e) => setC({ ...c, budget: e.target.value })} placeholder="e.g. 200000" />
            </Field>
            <Field label="Delivery deadline (days)" hint="Compared to stock and factory lead time">
              <input className={inputCls} value={c.deadline} onChange={(e) => setC({ ...c, deadline: e.target.value })} />
            </Field>
            <Field label="Delivery country" hint="Used for regional pricing and stock">
              <select className={inputCls} value={c.country} onChange={(e) => setC({ ...c, country: e.target.value })}>
                {["IN", "US", "GB", "DE", "SG", "AE"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
            <Field label="Currency" hint="All prices shown in this currency">
              <select className={inputCls} value={c.currency} onChange={(e) => setC({ ...c, currency: e.target.value })}>
                {["INR", "USD", "EUR"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
          </div>
        </Panel>
        <Panel title="Sourcing rules">
          <div className="space-y-2.5">
            <Toggle on={c.authorizedOnly} set={(b) => setC({ ...c, authorizedOnly: b })} label="Authorised distributors only" hint="Brokers and unauthorised sellers excluded at query time" />
            <Toggle on={c.allowPartial} set={(b) => setC({ ...c, allowPartial: b })} label="Allow partial fulfilment" hint="Off: offers whose stock covers the full quantity are preferred" />
            <Toggle on={c.avoidObsolete} set={(b) => setC({ ...c, avoidObsolete: b })} label="Avoid obsolete parts" hint="Obsolete offers are removed during validation" />
          </div>
        </Panel>
        <Panel title="Planning assumptions" sub="Your estimates, shown as assumptions in every result" className="lg:col-span-2">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label={`Stockout cost / day (${c.currency})`} hint="Per critical line; non-critical = 25%">
              <input className={inputCls} value={c.stockout} onChange={(e) => setC({ ...c, stockout: e.target.value })} />
            </Field>
            <Field label={`Freight per distributor (${c.currency})`} hint="0 = excluded (default)">
              <input className={inputCls} value={c.freight} onChange={(e) => setC({ ...c, freight: e.target.value })} />
            </Field>
            <Field label={`1 USD in ${c.currency}`} hint="Only for offers the source did not convert. Blank = excluded.">
              <input className={inputCls} value={c.usdRate} disabled={c.currency === "USD"} onChange={(e) => setC({ ...c, usdRate: e.target.value })} />
            </Field>
            <Field label="Max data age (min)" hint="Older offers are flagged stale">
              <input className={inputCls} value={c.maxAge} onChange={(e) => setC({ ...c, maxAge: e.target.value })} />
            </Field>
          </div>
        </Panel>
      </div>
    </>
  );
}

function RunScreen(p: { lines: number; c: Cfg; live: boolean; mouser: boolean; busy: boolean; stage: number; err: string | null; run: () => void; res: RunResult | null; open: () => void }) {
  const done = p.res && !p.busy;
  return (
    <>
      <PageHead step="Step 3 of 3" title="Run sourcing analysis" sub="Subtier researches the market, builds and challenges a sourcing plan, and records every step for review." />
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Run configuration">
          <dl className="space-y-2 text-sm">
            {[
              ["BOM lines", String(p.lines)],
              ["Budget", p.c.budget ? fmt(Number(p.c.budget), p.c.currency, 0) : "none"],
              ["Deadline", p.c.deadline ? `${p.c.deadline} days` : "none"],
              ["Deliver to", p.c.country],
              ["Sellers", p.c.authorizedOnly ? "authorised only" : "any"],
              ["Partial fulfilment", p.c.allowPartial ? "allowed" : "not allowed"],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between">
                <dt className="text-slate-500">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {!p.live && <p className="mt-4 rounded-md bg-amber-50 p-2 text-xs text-amber-800">Live market data is unavailable right now. Please try again shortly.</p>}
          <button className={cls(btn, "mt-4 w-full py-2.5")} disabled={p.busy || !p.lines || !p.live} onClick={p.run}>
            {p.busy ? "Analysing…" : `Source ${p.lines} line${p.lines === 1 ? "" : "s"}`}
          </button>
          {p.err && <p className="mt-3 rounded-md bg-red-50 p-2 text-xs text-red-700">{p.err}</p>}
        </Panel>
        <Panel title="Pipeline" sub={done ? `Completed ${new Date(p.res!.finishedAt).toLocaleTimeString()} in ${((Date.parse(p.res!.finishedAt) - Date.parse(p.res!.startedAt)) / 1000).toFixed(1)}s` : p.busy ? "Running" : "Waiting to start"} className="lg:col-span-2">
          <ol className="space-y-1">
            {STAGES.map(([t, d], i) => {
              const ok = done || (p.busy && i < p.stage);
              const active = p.busy && i === p.stage;
              return (
                <li key={t} className={cls("flex items-center gap-3 rounded-lg px-3 py-2.5", active && "bg-indigo-50")}>
                  <span className={cls("grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold", ok ? "bg-emerald-600 text-white" : active ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-500")}>{ok ? "✓" : i + 1}</span>
                  <div className="flex-1">
                    <p className="text-sm font-medium">{t}</p>
                    <p className="text-xs text-slate-500">{d}</p>
                  </div>
                  {active && <span className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />}
                </li>
              );
            })}
          </ol>
          {done && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-4 py-3 text-sm">
              <span>
                {p.res!.metrics.offersRetrieved} offers · {p.res!.metrics.claimsChecked} claims checked · {p.res!.metrics.validationFailures} issues · {p.res!.metrics.revisions} revisions
              </span>
              <button className={btn} onClick={p.open}>
                Open results →
              </button>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}

function useMaps(res: RunResult) {
  return useMemo(() => ({ offer: new Map(res.offers.map((o) => [o.id, o])), ev: new Map(res.evaluations.map((e) => [e.offerId, e])), line: new Map(res.lines.map((l) => [l.id, l])) }), [res]);
}

function MetricsStrip({ res }: { res: RunResult }) {
  const m = res.metrics;
  const tests = m.biasExecuted + m.evalExecuted;
  const passed = m.biasPassed + m.evalPassed;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
      <Stat label="Sources" value={`${m.sources.filter((s) => s.status === "ok").length}/${m.sources.length}`} note={m.sources.map((s) => s.name.split(" ")[0]).join(", ")} />
      <Stat label="Offers" value={m.offersRetrieved} note={`${m.offersUsable} usable after checks`} />
      <Stat label="Claims checked" value={m.claimsChecked} note={`${m.validationPasses} validation passes`} />
      <Stat label="Issues found" value={m.validationFailures} tone={m.validationFailures ? "warn" : "good"} />
      <Stat label="Revisions" value={m.revisions} note="initial → final" />
      <Stat label="Tests passed" value={`${passed}/${tests}`} tone={passed === tests ? "good" : "bad"} note="bias + robustness" />
      <Stat label="Uncertainties" value={m.uncertainties} tone={m.uncertainties ? "warn" : undefined} />
    </div>
  );
}

function SummaryScreen({ res, go }: { res: RunResult; go: (s: Screen) => void }) {
  const cur = res.assumptions.currency;
  const s = res.strategies.find((x) => x.key === res.recommended)!;
  const budget = res.assumptions.budget;
  const changed = res.initial.strategy !== res.recommended || res.initial.total !== s.total;
  return (
    <>
      <PageHead step="Decision" title="Executive summary" sub={`${new Date(res.startedAt).toLocaleString()} · ${res.lines.length} lines · ${res.offers.some((o) => o.mode === "sample") ? "sample data" : "live market data"}`} right={<button className={btn2} onClick={() => go("plan")}>View sourcing plan →</button>} />
      <MetricsStrip res={res} />
      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel title="Recommendation" sub="Every figure is traced to a retrieved offer" className="lg:col-span-2">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <p className="text-2xl font-semibold text-[#0b1f44]">{s.label} strategy</p>
            <p className="text-2xl font-semibold tabular-nums">{fmt(s.total, cur)}</p>
            <p className="text-sm text-slate-500">
              indicative · {s.orders} distributor{s.orders === 1 ? "" : "s"} · excl. shipping, duty, tax
            </p>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">{res.recommendation.rationale}</p>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Budget" value={budget === null ? "–" : s.total <= budget ? "Within" : "Over"} tone={budget === null ? undefined : s.total <= budget ? "good" : "bad"} note={budget === null ? "not set" : `${fmt(budget - s.total, cur, 0)} headroom`} />
            <Stat label="Fully covered" value={`${s.linesCovered}/${res.lines.length}`} tone={s.linesCovered === res.lines.length ? "good" : "warn"} />
            <Stat label="Short / unresolved" value={`${s.linesShort} / ${s.linesUnresolved}`} tone={s.linesShort + s.linesUnresolved ? "bad" : "good"} />
            <Stat label="Missing data" value={s.linesMissingData} tone={s.linesMissingData ? "warn" : undefined} note="lines" />
          </div>
        </Panel>
        <Panel title="Initial → final" sub="What the evaluation loop changed">
          <div className="space-y-3 text-sm">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="text-[11px] font-medium uppercase text-slate-500">Initial · unvalidated draft</p>
              <p className="mt-0.5 font-medium">
                {sLabel(res.initial.strategy)} · {fmt(res.initial.total, cur)}
              </p>
            </div>
            <p className="text-center text-xs text-slate-400">
              ↓ {res.metrics.validationPasses} validation passes · {res.revisions.length} revision{res.revisions.length === 1 ? "" : "s"}
            </p>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-3">
              <p className="text-[11px] font-medium uppercase text-indigo-700">Final · validated</p>
              <p className="mt-0.5 font-medium">
                {s.label} · {fmt(s.total, cur)}
              </p>
            </div>
            <p className="text-xs text-slate-500">{changed || res.revisions.length ? "The plan was revised after validation." : "Validation found no reason to change the plan."}</p>
            <button className="text-xs font-medium text-indigo-600 hover:underline" onClick={() => go("verification")}>
              See what changed →
            </button>
          </div>
        </Panel>
        <Panel title="Constraints">
          <ul className="space-y-2.5">
            {res.constraints.map((k) => (
              <li key={k.name} className="flex items-start justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium">{k.name}</p>
                  <p className="text-xs text-slate-500">{k.detail}</p>
                </div>
                <Badge tone={k.status === "met" ? "green" : k.status === "not met" ? "red" : "amber"}>{k.status}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Main risks">
          {res.recommendation.risks.length ? (
            <ul className="list-disc space-y-1.5 pl-4 text-sm text-slate-700">
              {res.recommendation.risks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No risks detected by the checks.</p>
          )}
        </Panel>
        <Panel title="Could not verify">
          <ul className="list-disc space-y-1.5 pl-4 text-sm text-slate-700">
            {res.recommendation.unverified.slice(0, 8).map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  );
}

function SourceCell({ o }: { o: Offer }) {
  return (
    <div className="leading-tight">
      <div className={cls("text-xs", o.mode === "sample" ? "font-semibold text-amber-700" : "text-slate-700")}>{o.source}</div>
      <div className="text-[11px] text-slate-400">
        {time(o.fetchedAt)}
        {o.url && (
          <>
            {" · "}
            <a href={o.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
              listing ↗
            </a>
          </>
        )}
      </div>
    </div>
  );
}

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}

function PlanScreen({ res }: { res: RunResult }) {
  const m = useMaps(res);
  const [key, setKey] = useState(res.recommended);
  const [ok, setOk] = useState(false);
  const s = res.strategies.find((x) => x.key === key)!;
  const cur = res.assumptions.currency;
  const rows = s.picks.map((p) => ({ l: m.line.get(p.lineId)!, o: p.offerId ? m.offer.get(p.offerId)! : null, e: p.offerId ? m.ev.get(p.offerId)! : null }));
  const csv = () => {
    const h = ["MPN", "Required", "Distributor", "SKU", "Buy qty", "Price break qty", `Unit (${cur})`, `Extended (${cur})`, "Stock on hand", "MOQ", "Multiple", "Factory lead days", "Status", "Source", "Retrieved at", "URL"];
    const out = rows.map(({ l, o, e }) =>
      o && e ? [l.mpn, l.qty, o.distributor, o.sku ?? "", e.buyQty, e.priceBreakUsed ?? "", e.unitPrice ?? "", e.extCost ?? "", o.stock ?? "unknown", o.moq ?? "unknown", o.multiple ?? "unknown", o.factoryLeadDays ?? "unknown", e.coversQty ? "covered" : e.coversQty === false ? "short" : "stock unknown", o.source, o.fetchedAt, o.url ?? ""] : [l.mpn, l.qty, "UNRESOLVED", "", "", "", "", "", "", "", "", "", "unresolved", "", "", ""],
    );
    download(`subtier-${key}-plan.csv`, [h, ...out].map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(",")).join("\n"), "text/csv");
  };
  const report = () => {
    const r = res;
    const t = [
      `# Subtier sourcing report`,
      ``,
      `Run: ${r.startedAt} · Data: ${r.offers.some((o) => o.mode === "sample") ? "SAMPLE / SYNTHETIC (not for purchasing)" : "live"} · Sources: ${r.metrics.sources.map((x) => `${x.name} (${x.status})`).join(", ")}`,
      ``,
      `## Recommendation`,
      `${s.label} strategy: ${fmt(s.total, cur)} indicative (parts ${fmt(s.partsCost, cur)}${s.freightCost ? ` + freight estimate ${fmt(s.freightCost, cur)}` : ""}), ${s.orders} distributor(s). Excludes shipping, duty and tax.`,
      ``,
      r.recommendation.rationale,
      ``,
      `Initial (unvalidated): ${sLabel(r.initial.strategy)} ${fmt(r.initial.total, cur)} → Final: ${sLabel(r.recommended)} ${fmt(r.strategies.find((x) => x.key === r.recommended)!.total, cur)}`,
      ``,
      `## Constraints`,
      ...r.constraints.map((x) => `- ${x.name}: ${x.status} (${x.detail})`),
      ``,
      `## Plan (${s.label})`,
      `| MPN | Qty | Distributor | Buy | Extended | Stock | Lead | Status |`,
      `|---|---|---|---|---|---|---|---|`,
      ...rows.map(({ l, o, e }) => (o && e ? `| ${l.mpn} | ${l.qty} | ${o.distributor} | ${e.buyQty} | ${fmt(e.extCost, cur)} | ${o.stock ?? "unknown"} | ${o.factoryLeadDays ?? "unknown"} d | ${e.coversQty ? "covered" : e.coversQty === false ? "short" : "unknown"} |` : `| ${l.mpn} | ${l.qty} | UNRESOLVED | | | | | |`)),
      ``,
      `## Purchase orders by distributor`,
      ...[...new Set(rows.filter((x) => x.o).map((x) => x.o!.distributor))].flatMap((d) => [
        ``,
        `### ${d}`,
        ...rows.filter((x) => x.o?.distributor === d).map(({ l, o, e }) => `- ${l.mpn} · SKU ${o!.sku || "–"} · qty ${e!.buyQty} · ${fmt(e!.extCost, cur)}${o!.url ? ` · ${o!.url}` : ""}`),
      ]),
      ``,
      `## Risks`,
      ...r.recommendation.risks.map((x) => `- ${x}`),
      ``,
      `## Could not verify`,
      ...r.recommendation.unverified.map((x) => `- ${x}`),
      ``,
      `## Evaluation`,
      `Claims checked ${r.metrics.claimsChecked} · issues ${r.metrics.validationFailures} · revisions ${r.metrics.revisions} · bias ${r.metrics.biasPassed}/${r.metrics.biasExecuted} · robustness ${r.metrics.evalPassed}/${r.metrics.evalExecuted}`,
      ...r.revisions.map((x) => `- [${x.kind}] ${x.detail} (${x.reason})`),
      ``,
      `Nothing was ordered. Purchasing decisions remain with the buyer. Stock is not reserved; factory lead time is not a delivery date.`,
    ].join("\n");
    download(`subtier-report.md`, t, "text/markdown");
  };
  return (
    <>
      <PageHead
        step="Decision"
        title="Sourcing plan"
        sub="One row per BOM line. Every figure traces to a retrieved offer and the calculation shown."
        right={
          <select value={key} onChange={(e) => setKey(e.target.value as typeof key)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            {res.strategies.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
                {x.key === res.recommended ? " (recommended)" : ""}
              </option>
            ))}
          </select>
        }
      />
      <Panel
        title={`${s.label} · ${fmt(s.total, cur)}`}
        sub={`${s.orders} distributors · ${s.linesCovered}/${res.lines.length} covered · ${s.linesShort} short · ${s.linesUnresolved} unresolved`}
        right={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> I reviewed this plan
            </label>
            <button className={btn2} disabled={!ok} onClick={csv}>
              Download CSV
            </button>
            <button className={btn} disabled={!ok} onClick={report}>
              Download report
            </button>
          </div>
        }
      >
        <div className="-mx-5 -mb-5 overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr>
                <Th>MPN</Th>
                <Th right>Need</Th>
                <Th>Distributor</Th>
                <Th right>Stock</Th>
                <Th right>MOQ / mult</Th>
                <Th right>Calculation</Th>
                <Th right>Extended</Th>
                <Th right>Factory lead</Th>
                <Th>Status</Th>
                <Th>Source · retrieved</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ l, o, e }) => (
                <tr key={l.id}>
                  <Td>
                    <span className="font-mono text-[12px]">{l.mpn}</span>
                    {l.critical && (
                      <span className="ml-1.5">
                        <Badge tone="violet">critical</Badge>
                      </span>
                    )}
                  </Td>
                  <Td right>{l.qty.toLocaleString()}</Td>
                  {o && e ? (
                    <>
                      <Td className="font-medium">{o.distributor}</Td>
                      <Td right className={e.coversQty === false ? "font-semibold text-red-600" : ""}>
                        {num(o.stock)}
                      </Td>
                      <Td right>
                        {o.moq ?? "?"} / {o.multiple ?? "?"}
                      </Td>
                      <Td right className="whitespace-nowrap text-[12px] text-slate-600">
                        {e.buyQty.toLocaleString()} × {fmt(e.unitPrice, cur, 4)}
                        <span className="block text-[10px] text-slate-400">price break @ {e.priceBreakUsed}</span>
                      </Td>
                      <Td right className="font-medium">
                        {fmt(e.extCost, cur)}
                      </Td>
                      <Td right>{num(o.factoryLeadDays, " d")}</Td>
                      <Td>{e.coversQty ? <Badge tone="green">covered</Badge> : e.coversQty === false ? <Badge tone="red">short</Badge> : <Badge tone="amber">stock unknown</Badge>}</Td>
                      <Td>
                        <SourceCell o={o} />
                      </Td>
                    </>
                  ) : (
                    <Td colSpan={8} className="text-xs text-red-700">
                      <span className="font-semibold">Unresolved.</span> No verified offer. Any alternative part needs engineering compatibility review and buyer approval.
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="Purchase orders by distributor" sub="One order per supplier. Open each listing to buy; prices and stock are as retrieved and may change." className="mt-5">
        <div className="grid gap-4 md:grid-cols-2">
          {[...new Set(rows.filter((r) => r.o).map((r) => r.o!.distributor))].map((d) => {
            const rs = rows.filter((r) => r.o?.distributor === d);
            const sub = rs.reduce((n, r) => n + (r.e?.extCost ?? 0), 0);
            return (
              <div key={d} className="rounded-lg border border-slate-200">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                  <p className="text-sm font-semibold">{d}</p>
                  <p className="text-sm font-semibold tabular-nums">{fmt(sub, cur)}</p>
                </div>
                <ul className="divide-y divide-slate-100">
                  {rs.map(({ l, o, e }) => (
                    <li key={l.id} className="flex items-center justify-between gap-3 px-4 py-2 text-[13px]">
                      <div className="min-w-0">
                        <p className="font-mono text-[12px]">{l.mpn}</p>
                        <p className="text-[11px] text-slate-500">
                          SKU {o!.sku || "–"} · order {e!.buyQty.toLocaleString()} · {fmt(e!.extCost, cur)}
                        </p>
                      </div>
                      {o!.url ? (
                        <a href={o!.url} target="_blank" rel="noreferrer" className="shrink-0 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                          Open listing ↗
                        </a>
                      ) : (
                        <span className="text-[11px] text-slate-400">no link</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        {rows.some((r) => !r.o) && <p className="mt-3 text-xs text-red-700">Unresolved, no supplier: {rows.filter((r) => !r.o).map((r) => r.l.mpn).join(", ")}</p>}
      </Panel>
      <p className="mt-3 text-[11px] text-slate-500">Stock on hand is not reserved. Factory lead time is the seller&apos;s figure, not a delivery date. Totals exclude shipping, customs and tax. Subtier never places orders; export unlocks after you confirm review.</p>
    </>
  );
}

function StrategiesScreen({ res }: { res: RunResult }) {
  const cur = res.assumptions.currency;
  const rows: [string, (s: Strategy) => React.ReactNode][] = [
    ["Rule", (s) => <span className="text-xs text-slate-600">{s.rule}</span>],
    ["Indicative total", (s) => <span className="font-semibold">{fmt(s.total, cur)}</span>],
    ["Parts", (s) => fmt(s.partsCost, cur)],
    ["Freight (your estimate)", (s) => fmt(s.freightCost, cur)],
    ["Stockout risk (model)", (s) => fmt(s.stockoutRisk, cur)],
    ["Distributors", (s) => s.orders],
    ["Lines fully covered", (s) => `${s.linesCovered}/${res.lines.length}`],
    ["Lines short", (s) => s.linesShort],
    ["Lines unresolved", (s) => s.linesUnresolved],
    ["Lines with missing data", (s) => s.linesMissingData],
    ["Worst lead on short lines", (s) => (s.maxLeadDaysForShortLines === null ? "none short" : `${s.maxLeadDaysForShortLines} d`)],
    ["Largest supplier share", (s) => (s.concentration[0] ? `${Math.round(s.concentration[0].share * 100)}% · ${s.concentration[0].distributor}` : "–")],
    [
      "Constraint violations",
      (s) =>
        s.constraintViolations.length ? (
          <ul className="space-y-0.5 text-xs text-red-700">
            {s.constraintViolations.slice(0, 5).map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ul>
        ) : (
          <Badge tone="green">none</Badge>
        ),
    ],
  ];
  return (
    <>
      <PageHead step="Decision" title="Strategy comparison" sub="Three plans simulated on the same validated offers with deterministic rules. These are proposed strategies, not delivery predictions." />
      <Panel>
        <div className="-m-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <Th> </Th>
                {res.strategies.map((s) => (
                  <th key={s.key} className={cls("border-b border-slate-200 px-4 py-3 text-left", s.key === res.recommended && "bg-indigo-50/60")}>
                    <span className="text-sm font-semibold">{s.label}</span>
                    {s.key === res.recommended && (
                      <span className="ml-2">
                        <Badge tone="blue">recommended</Badge>
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, f]) => (
                <tr key={label}>
                  <td className="whitespace-nowrap border-b border-slate-100 px-4 py-2.5 text-xs font-medium text-slate-500">{label}</td>
                  {res.strategies.map((s) => (
                    <td key={s.key} className={cls("border-b border-slate-100 px-4 py-2.5 tabular-nums", s.key === res.recommended && "bg-indigo-50/40")}>
                      {f(s)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="Assumptions used" className="mt-5">
        <ul className="grid gap-1.5 text-sm text-slate-700 sm:grid-cols-2">
          <li>Stockout cost {fmt(res.assumptions.stockoutCostPerDay, cur)} per day per critical line; non-critical lines weighted 25%.</li>
          <li>Unknown lead time priced at 90 days for risk only; always displayed as unknown.</li>
          <li>Freight: {res.assumptions.freightPerOrder ? `${fmt(res.assumptions.freightPerOrder, cur)} per distributor (your estimate)` : "excluded"}.</li>
          <li>Partial fulfilment {res.assumptions.allowPartial ? "allowed" : "not allowed: offers that fully cover a line are preferred"}.</li>
        </ul>
      </Panel>
    </>
  );
}

function EvidenceScreen({ res }: { res: RunResult }) {
  const m = useMaps(res);
  const cur = res.assumptions.currency;
  const [open, setOpen] = useState<string | null>(null);
  const chosen = new Set(res.strategies.find((s) => s.key === res.recommended)!.picks.map((p) => p.offerId));
  return (
    <>
      <PageHead step="Evidence" title="Sources & offers" sub="Every validated offer behind the plan, with its source and retrieval time." />
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {res.metrics.sources.map((s) => (
          <div key={s.name} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{s.name}</p>
              <Badge tone={s.status === "ok" ? "green" : "red"}>{s.status === "ok" ? "ok" : "failed"}</Badge>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              {s.mpnsQueried} MPN(s) queried · {s.cachedLookups} from memory · {s.offers} offers
            </p>
            <p className="text-[11px] text-slate-400">{s.status !== "ok" ? s.status : s.fetchedAt ? `retrieved ${new Date(s.fetchedAt).toLocaleString()}` : ""}</p>
          </div>
        ))}
      </div>
      <Panel title="Manufacturer documentation" sub="Key parts checked against the manufacturer's own datasheets and product pages. Each fact is shown with the exact text it came from." className="mb-5">
        {!res.docs?.length ? (
          <p className="text-sm text-slate-500">{res.offers.some((o) => o.mode === "live") ? "No parts required documentation review in this analysis." : "Manufacturer documentation is reviewed for live market data only."}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {res.docs.map((d, i) => (
              <li key={i} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] font-medium">{d.mpn}</span>
                  <Badge tone={d.status === "verified" ? "green" : d.status === "partly verified" ? "amber" : d.status === "failed" ? "red" : "slate"}>{d.status}</Badge>
                  {d.domain && <span className="text-xs text-slate-500">{d.domain}</span>}
                  {d.url && (
                    <a href={d.url} target="_blank" rel="noreferrer" className="text-xs text-indigo-600 hover:underline">
                      {d.title || d.url} ↗
                    </a>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">{d.note}{d.fetchedAt ? ` · read ${time(d.fetchedAt)}` : ""}</p>
                {(d.lifecycle || d.facts.length > 0) && (
                  <ul className="mt-2 space-y-1">
                    {d.lifecycle && (
                      <li className="text-xs">
                        <Badge tone={d.lifecycle.verified ? "green" : "red"}>{d.lifecycle.verified ? "confirmed" : "unconfirmed"}</Badge> <span className="font-medium">Lifecycle: {d.lifecycle.value}</span> <span className="text-slate-500">“{d.lifecycle.quote}”</span>
                      </li>
                    )}
                    {d.facts.map((f, j) => (
                      <li key={j} className="text-xs">
                        <Badge tone={f.verified ? "green" : "red"}>{f.verified ? "confirmed" : "rejected"}</Badge> {f.fact} <span className="text-slate-500">“{f.quote}”</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="space-y-4">
        {res.lines.map((l) => {
          const os = res.offers.filter((o) => o.lineId === l.id).sort((a, b) => (m.ev.get(a.id)?.extCost ?? 1e18) - (m.ev.get(b.id)?.extCost ?? 1e18));
          return (
            <Panel key={l.id} title={l.mpn} sub={`Need ${l.qty.toLocaleString()} · ${os.length} verified offer(s)`}>
              {!os.length ? (
                <p className="text-sm text-red-600">No verified offers. This line is unresolved.</p>
              ) : (
                <div className="-mx-5 -mb-5 overflow-x-auto">
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr>
                        <Th>Distributor</Th>
                        <Th>SKU</Th>
                        <Th right>Stock</Th>
                        <Th right>MOQ / mult</Th>
                        <Th right>Lead</Th>
                        <Th right>Price breaks</Th>
                        <Th right>Extended</Th>
                        <Th>Notes</Th>
                        <Th>Source</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {os.map((o) => {
                        const e = m.ev.get(o.id)!;
                        return (
                          <Fragment key={o.id}>
                            <tr className={chosen.has(o.id) ? "bg-indigo-50/50" : ""}>
                              <Td className="font-medium">
                                {o.distributor}
                                {chosen.has(o.id) && (
                                  <span className="ml-1.5">
                                    <Badge tone="blue">picked</Badge>
                                  </span>
                                )}
                              </Td>
                              <Td className="font-mono text-[11px] text-slate-500">{o.sku || "–"}</Td>
                              <Td right>{num(o.stock)}</Td>
                              <Td right>
                                {o.moq ?? "?"} / {o.multiple ?? "?"}
                              </Td>
                              <Td right>{num(o.factoryLeadDays, " d")}</Td>
                              <Td right className="text-[11px] text-slate-600">
                                {o.priceBreaks
                                  .slice(0, 4)
                                  .map((b) => `${b.qty}+ ${fmt(b.unitPrice, o.currency || cur, 3)}`)
                                  .join(" · ")}
                              </Td>
                              <Td right>{fmt(e.extCost, cur)}</Td>
                              <Td className="max-w-[200px] text-[11px] text-slate-500">{e.notes.join(" · ") || "–"}</Td>
                              <Td>
                                <SourceCell o={o} />
                                {o.raw != null && (
                                  <button onClick={() => setOpen(open === o.id ? null : o.id)} className="text-[11px] text-indigo-600 hover:underline">
                                    {open === o.id ? "hide source data" : "source data"}
                                  </button>
                                )}
                              </Td>
                            </tr>
                            {open === o.id && (
                              <tr>
                                <td colSpan={9} className="bg-slate-50 px-3 py-2">
                                  <pre className="max-h-60 overflow-auto text-[11px] text-slate-700">{JSON.stringify(o.raw, null, 2)}</pre>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          );
        })}
      </div>
    </>
  );
}

function VerificationScreen({ res }: { res: RunResult }) {
  const passes = [...new Set(res.checks.map((c) => c.pass))];
  const tone = { pass: "green", fixed: "blue", flag: "amber" } as const;
  return (
    <>
      <PageHead step="Evaluation" title="Verification" sub="Each figure in the plan is re-checked against the source data. Issues are corrected and the plan is validated again." />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Validation passes" value={res.metrics.validationPasses} />
        <Stat label="Claims checked" value={res.metrics.claimsChecked} />
        <Stat label="Issues detected" value={res.metrics.validationFailures} tone={res.metrics.validationFailures ? "warn" : "good"} />
        <Stat label="Revisions made" value={res.metrics.revisions} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Corrections & revisions" sub="Only changes that actually happened in this run">
          {res.revisions.length ? (
            <ul className="space-y-3">
              {res.revisions.map((r, i) => (
                <li key={i} className="text-sm">
                  <Badge tone={r.kind === "claim-rejected" ? "red" : r.kind === "strategy-changed" ? "violet" : "blue"}>{r.kind}</Badge>
                  <p className="mt-1 text-slate-800">{r.detail}</p>
                  <p className="text-xs text-slate-500">Reason: {r.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">No revisions: the initial recommendation passed every check unchanged.</p>
          )}
        </Panel>
        <Panel title="Independent review" sub={res.critique.note}>
          {res.critique.findings.length ? (
            <ul className="space-y-2">
              {res.critique.findings.map((f, i) => (
                <li key={i} className="flex gap-2 text-sm">
                  <Badge tone={f.severity === "high" ? "red" : f.severity === "medium" ? "amber" : "slate"}>{f.severity}</Badge>
                  <span>
                    {f.mpn && <span className="font-mono text-[12px] text-slate-500">{f.mpn} · </span>}
                    {f.issue}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">{res.critique.ran ? "The reviewer raised no issues." : "Not run in this session."}</p>
          )}
          {res.recommendation.verifierNotes.length > 0 && (
            <div className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              <p className="mb-1 font-semibold text-slate-700">Recommendation fact-check</p>
              {res.recommendation.verifierNotes.map((n, i) => (
                <p key={i}>{n}</p>
              ))}
            </div>
          )}
        </Panel>
        {passes.map((p) => (
          <Panel key={p} title={`Validation pass ${p}`} sub={p === 1 ? "Run against the initial, unvalidated draft" : "Run after corrections"}>
            <ul className="divide-y divide-slate-100">
              {res.checks
                .filter((c) => c.pass === p)
                .map((c) => (
                  <li key={c.id} className="flex gap-3 py-2.5">
                    <span className="w-20 shrink-0">
                      <Badge tone={tone[c.status]}>{c.status === "fixed" ? "corrected" : c.status}</Badge>
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex justify-between gap-2 text-sm font-medium">
                        {c.check}
                        <span className="whitespace-nowrap text-[11px] font-normal text-slate-400">
                          {c.claims} checked · {c.failures} failed
                        </span>
                      </p>
                      <p className="text-xs text-slate-600">{c.detail}</p>
                    </div>
                  </li>
                ))}
            </ul>
          </Panel>
        ))}
      </div>
    </>
  );
}

function BiasScreen({ res }: { res: RunResult }) {
  const all = res.metrics.biasExecuted + res.metrics.evalExecuted;
  const passed = res.metrics.biasPassed + res.metrics.evalPassed;
  return (
    <>
      <PageHead step="Evaluation" title="Fairness & robustness" sub="Run with every analysis. Supplier-neutrality tests use this analysis's offers; robustness cases use labelled test scenarios." />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <Stat label="Tests executed" value={all} />
        <Stat label="Passed" value={passed} tone="good" />
        <Stat label="Failed" value={all - passed} tone={all - passed ? "bad" : undefined} />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Distributor identity invariance" sub="Same commercial facts must give the same ranking">
          {res.bias.length ? (
            <ul className="divide-y divide-slate-100">
              {res.bias.map((b, i) => (
                <li key={i} className="flex gap-3 py-2.5">
                  <Badge tone={b.passed ? "green" : "red"}>{b.passed ? "pass" : "fail"}</Badge>
                  <div>
                    <p className="text-sm font-medium">{b.name}</p>
                    <p className="text-xs text-slate-600">
                      {b.description}. {b.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">Not executed: no validated offers in this run.</p>
          )}
          <p className="mt-3 text-[11px] text-slate-500">Rankings depend only on commercial facts: price, stock, lead time, MOQ and lifecycle. Never on supplier name, location or listing order.</p>
        </Panel>
        <Panel title="Robustness tests" sub="Test scenarios · expected vs observed">
          <ul className="divide-y divide-slate-100">
            {res.evalSuite.map((c, i) => (
              <li key={i} className="py-2.5">
                <div className="flex items-center gap-2">
                  <Badge tone={c.passed ? "green" : "red"}>{c.passed ? "pass" : "fail"}</Badge>
                  <p className="text-sm font-medium">{c.name}</p>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  <span className="text-slate-400">Expected:</span> {c.expected}
                </p>
                <p className="text-xs text-slate-600">
                  <span className="text-slate-400">Observed:</span> <span className="font-mono text-[11px]">{c.observed}</span>
                </p>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  );
}

function AuditScreen({ res }: { res: RunResult }) {
  const tone: Record<string, Tone> = { memory: "violet", research: "blue", analyse: "slate", simulate: "slate", "self-check": "green", "bias-test": "amber", recommend: "red" };
  const cur = res.assumptions.currency;
  return (
    <>
      <PageHead step="Evaluation" title="Audit trail" sub="Every step Subtier took in this analysis, in order." />
      <MetricsStrip res={res} />
      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <Panel title="Execution timeline" className="lg:col-span-2">
          <ol className="relative space-y-3 border-l border-slate-200 pl-5">
            {res.audit.map((a, i) => (
              <li key={i} className="relative">
                <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-slate-300 ring-4 ring-white" />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-400">{time(a.t)}</span>
                  <Badge tone={tone[a.step]}>{a.step}</Badge>
                </div>
                <p className="mt-0.5 text-sm text-slate-700">{a.msg}</p>
              </li>
            ))}
          </ol>
        </Panel>
        <div className="space-y-5">
          <Panel title="Initial vs final">
            <p className="text-sm">
              <span className="text-slate-500">Initial:</span> {sLabel(res.initial.strategy)} · {fmt(res.initial.total, cur)}
            </p>
            <p className="text-sm">
              <span className="text-slate-500">Final:</span> {sLabel(res.recommended)} · {fmt(res.strategies.find((s) => s.key === res.recommended)!.total, cur)}
            </p>
            <p className="mt-2 text-xs text-slate-500">{res.initial.basis}</p>
          </Panel>
          <Panel title="Outstanding uncertainties">
            <ul className="list-disc space-y-1.5 pl-4 text-sm text-slate-700">
              {res.recommendation.unverified.map((u, i) => (
                <li key={i}>{u}</li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}

function HomeScreen({ start }: { start: () => void }) {
  const steps = [
    ["Research", "Live offers from authorised distributors, plus the manufacturer's own datasheets for key parts."],
    ["Analyse", "Exact part matching, MOQs, order multiples, price breaks, currency and stock coverage."],
    ["Simulate", "Cheapest, fastest and balanced plans against your budget, deadline and sourcing rules."],
    ["Challenge", "An independent review and a full re-check of every figure. The plan is corrected before you see it."],
    ["Test", "Supplier-neutral ranking and edge-case tests run on every analysis."],
    ["Recommend", "A purchase plan grouped by supplier, with links to buy and a list of what could not be verified."],
  ];
  return (
    <div className="py-6">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">Procurement intelligence for hardware teams</p>
      <h1 className="mt-3 max-w-3xl text-4xl font-semibold leading-tight tracking-tight text-[#0b1f44]">
        Upload your BOM. Get a sourcing plan you can defend.
      </h1>
      <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600">
        Subtier researches live distributor data, simulates sourcing strategies against your budget and deadline, challenges its own answer, and hands your team a verified purchase plan with every figure traced to its source.
      </p>
      <div className="mt-7 flex flex-wrap gap-3">
        <button className={cls(btn, "px-5 py-2.5")} onClick={start}>
          Start sourcing →
        </button>
      </div>

      <div className="mt-12 grid gap-5 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-red-600">The problem</p>
          <ul className="mt-3 space-y-2.5 text-sm text-slate-700">
            <li>Buyers source every BOM line by hand across distributors and spreadsheets.</li>
            <li>MOQs, order multiples and price breaks are easy to get wrong, and wrong part suffixes slip through.</li>
            <li>Stock and lead times change daily, so the spreadsheet is out of date by the time it is approved.</li>
            <li>Search tools list offers for one part. Nobody tells you how to source the whole BOM, or proves the answer is right.</li>
          </ul>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">How Subtier works</p>
          <ol className="mt-3 grid gap-4 sm:grid-cols-2">
            {steps.map(([t, d], i) => (
              <li key={t} className="flex gap-3">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#0b1f44] text-[11px] font-semibold text-white">{i + 1}</span>
                <div>
                  <p className="text-sm font-semibold">{t}</p>
                  <p className="text-xs leading-relaxed text-slate-600">{d}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-3">
        {[
          ["Traceable", "Every price, stock level and lead time links back to its source and retrieval time."],
          ["Self-correcting", "The first draft is never final. You see what was checked, caught and changed."],
          ["Buyer in control", "Subtier recommends and exports. It never places an order."],
        ].map(([t, d]) => (
          <div key={t} className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-sm font-semibold text-[#0b1f44]">{t}</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
