"use client";

import Papa from "papaparse";
import { useEffect, useMemo, useState } from "react";
import type { Offer, RunResult, Strategy } from "@/lib/types";

type InLine = { mpn: string; manufacturer?: string; description?: string; qty: number; critical: boolean };

const pick = (row: Record<string, string>, keys: string[]) => {
  for (const k of Object.keys(row)) {
    const n = k.toLowerCase().replace(/[^a-z]/g, "");
    if (keys.includes(n)) return row[k];
  }
  return undefined;
};

function parseRows(rows: Record<string, string>[]): InLine[] {
  return rows
    .map((r) => ({
      mpn: (pick(r, ["mpn", "partnumber", "manufacturerpartnumber", "mfrpartnumber", "mfrpn", "pn", "part"]) || "").trim(),
      manufacturer: pick(r, ["manufacturer", "mfr", "mfg", "brand"]),
      description: pick(r, ["description", "desc", "value"]),
      qty: Number(String(pick(r, ["qty", "quantity", "requiredqty", "count"]) || "").replace(/,/g, "")),
      critical: /^(y|yes|true|1|critical)$/i.test(String(pick(r, ["critical", "priority"]) || "").trim()),
    }))
    .filter((l) => l.mpn && l.qty > 0);
}

const money = (n: number | null | undefined, cur: string) =>
  n === null || n === undefined ? "unknown" : `${cur} ${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const val = (n: number | null | undefined, suffix = "") => (n === null || n === undefined ? <span className="text-amber-700">unknown</span> : `${n.toLocaleString()}${suffix}`);
const ago = (iso: string) => `at ${new Date(iso).toLocaleTimeString()}`;

function Card({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Pill({ ok, label, text }: { ok: boolean | null; label: string; text: string }) {
  const c = ok === null ? "bg-slate-100 text-slate-600" : ok ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-amber-50 text-amber-800 ring-amber-200";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1 ${c}`}>
      <span className="font-semibold">{label}</span> {text}
    </span>
  );
}

export default function Home() {
  const [status, setStatus] = useState<{ mouser: boolean; nexar: boolean; claude: boolean } | null>(null);
  const [lines, setLines] = useState<InLine[]>([]);
  const [paste, setPaste] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [fx, setFx] = useState<Record<string, string>>({ USD: "1", INR: "", EUR: "" });
  const [freight, setFreight] = useState("20");
  const [stockout, setStockout] = useState("5");
  const [maxAge, setMaxAge] = useState("30");
  const [forceSample, setForceSample] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<RunResult | null>(null);
  const [tab, setTab] = useState<"plan" | "offers" | "checks" | "bias" | "audit">("plan");
  const [approved, setApproved] = useState(false);

  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then(setStatus).catch(() => setStatus(null));
  }, []);

  const anyLive = status && (status.mouser || status.nexar);

  const onFile = (f: File) => {
    Papa.parse<Record<string, string>>(f, {
      header: true,
      skipEmptyLines: true,
      complete: (r) => {
        const ls = parseRows(r.data);
        if (!ls.length) setErr("Couldn't find MPN and quantity columns. Expected headers like 'MPN' and 'Qty'.");
        else {
          setErr(null);
          setLines(ls);
        }
      },
    });
  };

  const loadSample = async () => {
    const t = await (await fetch("/sample-bom.csv")).text();
    const r = Papa.parse<Record<string, string>>(t, { header: true, skipEmptyLines: true });
    setLines(parseRows(r.data));
  };

  const addPasted = () => {
    const ls = paste
      .split(/\n/)
      .map((l) => l.split(/[,\t;]/).map((x) => x.trim()))
      .filter((p) => p[0])
      .map((p) => ({ mpn: p[0], qty: Number(p[1] || 1), critical: /crit|yes/i.test(p[2] || "") }))
      .filter((l) => l.qty > 0);
    setLines((x) => [...x, ...ls]);
    setPaste("");
  };

  const run = async () => {
    setBusy(true);
    setErr(null);
    setApproved(false);
    try {
      const fxNum: Record<string, number> = {};
      for (const [k, v] of Object.entries(fx)) if (Number(v) > 0) fxNum[k] = Number(v);
      const r = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines,
          forceSample,
          assumptions: { currency, fxToDisplay: fxNum, freightPerOrder: Number(freight), stockoutCostPerDay: Number(stockout), maxOfferAgeMinutes: Number(maxAge) },
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRes(j);
      setTab("plan");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const sample = res?.offers.some((o) => o.mode === "sample");

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-indigo-600">Offzy · RTY Buildathon · Research track</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">BOM Sourcing Research Agent</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Upload a BOM. The agent pulls live distributor offers, simulates three sourcing strategies, checks its own math, tests itself for bias, and recommends a plan. It never places an order.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Pill ok={status ? status.mouser : null} label="Mouser" text={status?.mouser ? "live" : "pending key"} />
          <Pill ok={status ? status.nexar : null} label="Nexar/Octopart" text={status?.nexar ? "live" : "pending key"} />
          <Pill ok={status ? status.claude : null} label="Claude" text={status?.claude ? "live" : "rule fallback"} />
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card
          title={`1 · Bill of materials (${lines.length} lines)`}
          right={
            <button onClick={loadSample} className="text-xs font-medium text-indigo-600 hover:underline">
              Load example BOM
            </button>
          }
        >
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-sm text-slate-600 hover:border-indigo-400">
            <span className="font-medium text-slate-800">Upload BOM CSV</span>
            <span className="text-xs">Columns: MPN, Qty, optional Manufacturer, Description, Critical</span>
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          </label>
          <div className="mt-3 flex gap-2">
            <textarea
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={"Or type: MPN, qty, critical\nSTM32F103C8T6, 50, critical"}
              className="h-16 flex-1 rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs"
            />
            <button onClick={addPasted} className="self-end rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white">
              Add
            </button>
          </div>
          {lines.length > 0 && (
            <div className="mt-3 max-h-64 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="px-2 py-1.5">MPN</th>
                    <th className="px-2 py-1.5">Qty</th>
                    <th className="px-2 py-1.5" title="Critical lines carry higher stockout cost">Critical</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i} className="border-t border-slate-100">
                      <td className="px-2 py-1 font-mono">{l.mpn}</td>
                      <td className="px-2 py-1">
                        <input
                          type="number"
                          min={1}
                          value={l.qty}
                          onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, qty: Number(e.target.value) } : y)))}
                          className="w-20 rounded border border-slate-200 px-1"
                        />
                      </td>
                      <td className="px-2 py-1">
                        <input type="checkbox" checked={l.critical} onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, critical: e.target.checked } : y)))} />
                      </td>
                      <td className="px-2 py-1 text-right">
                        <button onClick={() => setLines((x) => x.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600">
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="2 · Buyer assumptions (shown in every result)">
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-600">Display currency</span>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5">
                <option>USD</option>
                <option>INR</option>
                <option>EUR</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-600">Freight per distributor order</span>
              <input value={freight} onChange={(e) => setFreight(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600">Stockout cost / day (critical line)</span>
              <input value={stockout} onChange={(e) => setStockout(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600">Max offer age (min)</span>
              <input value={maxAge} onChange={(e) => setMaxAge(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5" />
            </label>
          </div>
          <p className="mt-3 text-xs font-medium text-slate-600">FX rates into {currency} (blank = offers in that currency are excluded, not guessed)</p>
          <div className="mt-1 grid grid-cols-3 gap-2 text-xs">
            {Object.keys(fx)
              .filter((k) => k !== currency)
              .map((k) => (
                <label key={k} className="space-y-1">
                  <span className="text-slate-500">1 {k} =</span>
                  <input value={fx[k]} onChange={(e) => setFx({ ...fx, [k]: e.target.value })} placeholder={currency} className="w-full rounded border border-slate-300 px-2 py-1.5" />
                </label>
              ))}
          </div>
          <p className="mt-3 text-[11px] leading-snug text-slate-500">
            Non-critical lines carry 25% of the stockout cost. Unknown lead times are priced at 90 days for risk only and always shown as unknown.
          </p>
        </Card>

        <Card title="3 · Run the agent">
          <label className="flex items-start gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={forceSample || !anyLive} disabled={!anyLive} onChange={(e) => setForceSample(e.target.checked)} className="mt-0.5" />
            <span>
              Test mode: labelled <b>SAMPLE DATA</b> with fictional distributors.
              {anyLive && !forceSample && <span className="block font-medium text-emerald-700">Live mode: real distributor data will be fetched.</span>}
              {!anyLive && <span className="block text-amber-700">No distributor key configured yet, so test mode is the only option.</span>}
            </span>
          </label>
          <button
            onClick={run}
            disabled={busy || !lines.length}
            className="mt-4 w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {busy ? "Researching, simulating, verifying…" : `Research ${lines.length || ""} line${lines.length === 1 ? "" : "s"}`}
          </button>
          <ol className="mt-4 space-y-1 text-xs text-slate-600">
            {["Research live offers (Mouser, Octopart)", "Analyse MOQ, multiples, price breaks, FX", "Simulate Cheapest / Fastest / Balanced", "Self-check and revise until clean", "Bias test: names, order, region", "Recommend (Claude, number-verified)"].map((s, i) => (
              <li key={i} className="flex gap-2">
                <span className="font-mono text-slate-400">{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
          {err && <p className="mt-3 rounded bg-red-50 p-2 text-xs text-red-700">{err}</p>}
        </Card>
      </div>

      {res && (
        <>
          {sample && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900">
              TEST MODE · SAMPLE DATA. Distributors, prices and stock below are fictional and must not be used to buy.
            </div>
          )}
          <Summary res={res} />
          <div className="grid gap-4 md:grid-cols-3">
            {res.strategies.map((s) => (
              <StrategyCard key={s.key} s={s} rec={s.key === res.recommended} cur={res.assumptions.currency} />
            ))}
          </div>

          <div className="flex flex-wrap gap-1 border-b border-slate-200">
            {(
              [
                ["plan", "Recommended plan"],
                ["offers", `All offers (${res.offers.length})`],
                ["checks", `Self-check (${res.checks.filter((c) => c.status !== "pass").length} issues)`],
                ["bias", `Bias test (${res.bias.filter((b) => b.passed).length}/${res.bias.length})`],
                ["audit", `Audit trail (${res.audit.length})`],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`rounded-t-lg px-4 py-2 text-sm font-medium ${tab === k ? "border border-b-white border-slate-200 bg-white text-indigo-700" : "text-slate-500 hover:text-slate-800"}`}
              >
                {l}
              </button>
            ))}
          </div>

          {tab === "plan" && <PlanTable res={res} approved={approved} setApproved={setApproved} />}
          {tab === "offers" && <OffersTable res={res} />}
          {tab === "checks" && <Checks res={res} />}
          {tab === "bias" && <Bias res={res} />}
          {tab === "audit" && <Audit res={res} />}
        </>
      )}

      <footer className="pt-6 text-center text-xs text-slate-400">
        roadtoycmu · Offzy · Data from Mouser Search API and Octopart via Nexar, attributed per offer. Prices and stock are indicative and not reserved.
      </footer>
    </main>
  );
}

function Summary({ res }: { res: RunResult }) {
  const s = res.strategies.find((x) => x.key === res.recommended)!;
  const cur = res.assumptions.currency;
  return (
    <section className="grid gap-5 rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-5 shadow-sm lg:grid-cols-3">
      <div className="lg:col-span-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
          Recommendation · {res.recommendation.by === "claude" ? "Claude, verified against computed facts" : "deterministic rule"}
        </p>
        <h2 className="mt-1 text-xl font-bold">
          {s.label} plan · {money(s.total, cur)}{" "}
          <span className="text-sm font-normal text-slate-500">
            ({money(s.partsCost, cur)} parts + {money(s.freightCost, cur)} freight, {s.orders} order{s.orders === 1 ? "" : "s"})
          </span>
        </h2>
        <p className="mt-2 text-sm text-slate-700">{res.recommendation.rationale}</p>
        <p className="mt-3 text-xs text-slate-500">
          Sources: Mouser {res.modes.mouser} · Nexar {res.modes.nexar} · Claude {res.modes.claude} · Run {new Date(res.startedAt).toLocaleString()}
        </p>
      </div>
      <div className="space-y-3 text-sm">
        {res.recommendation.risks.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase text-red-600">Risks</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-700">
              {res.recommendation.risks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <p className="text-xs font-semibold uppercase text-amber-700">Could not verify</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-700">
            {res.recommendation.unverified.slice(0, 8).map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function StrategyCard({ s, rec, cur }: { s: Strategy; rec: boolean; cur: string }) {
  return (
    <div className={`rounded-xl border bg-white p-4 shadow-sm ${rec ? "border-indigo-500 ring-2 ring-indigo-200" : "border-slate-200"}`}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{s.label}</h3>
        {rec && <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold uppercase text-white">Recommended</span>}
      </div>
      <p className="text-xs text-slate-500">{s.rule}</p>
      <p className="mt-2 text-2xl font-bold">{money(s.total, cur)}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600">
        <dt>Parts</dt>
        <dd className="text-right">{money(s.partsCost, cur)}</dd>
        <dt>Freight ({s.orders} orders)</dt>
        <dd className="text-right">{money(s.freightCost, cur)}</dd>
        <dt>Stockout risk est.</dt>
        <dd className="text-right">{money(s.stockoutRisk, cur)}</dd>
        <dt>Lines in stock</dt>
        <dd className="text-right">
          {s.linesCovered}/{s.picks.length}
        </dd>
        <dt>Unresolved</dt>
        <dd className={`text-right ${s.linesUnresolved ? "font-semibold text-red-600" : ""}`}>{s.linesUnresolved}</dd>
        <dt>Worst lead (short lines)</dt>
        <dd className="text-right">{s.maxLeadDaysForShortLines === null ? "none short" : `${s.maxLeadDaysForShortLines} d factory`}</dd>
      </dl>
      {s.concentration[0] && (
        <div className="mt-3">
          <div className="flex h-2 overflow-hidden rounded-full bg-slate-100">
            {s.concentration.map((c, i) => (
              <div key={c.distributor} style={{ width: `${c.share * 100}%` }} className={["bg-indigo-500", "bg-sky-400", "bg-emerald-400", "bg-amber-400", "bg-rose-400"][i % 5]} title={`${c.distributor} ${Math.round(c.share * 100)}%`} />
            ))}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Spend: {s.concentration.map((c) => `${c.distributor} ${Math.round(c.share * 100)}%`).join(" · ")}
          </p>
        </div>
      )}
    </div>
  );
}

function useMaps(res: RunResult) {
  return useMemo(
    () => ({
      offer: new Map(res.offers.map((o) => [o.id, o])),
      ev: new Map(res.evaluations.map((e) => [e.offerId, e])),
      line: new Map(res.lines.map((l) => [l.id, l])),
    }),
    [res],
  );
}

function SourceCell({ o }: { o: Offer }) {
  return (
    <div className="leading-tight">
      <div className={o.mode === "sample" ? "font-semibold text-amber-700" : ""}>{o.source}</div>
      <div className="text-[10px] text-slate-400">
        fetched {ago(o.fetchedAt)}
        {o.url && (
          <>
            {" · "}
            <a href={o.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
              view
            </a>
          </>
        )}
      </div>
    </div>
  );
}

function PlanTable({ res, approved, setApproved }: { res: RunResult; approved: boolean; setApproved: (b: boolean) => void }) {
  const m = useMaps(res);
  const s = res.strategies.find((x) => x.key === res.recommended)!;
  const cur = res.assumptions.currency;
  const exportCsv = () => {
    const rows = [["MPN", "Required", "Distributor", "SKU", "Buy qty", `Unit (${cur})`, `Extended (${cur})`, "Stock", "Factory lead days", "Source", "Fetched at", "URL"]];
    for (const p of s.picks) {
      const l = m.line.get(p.lineId)!;
      const o = p.offerId ? m.offer.get(p.offerId) : null;
      const e = p.offerId ? m.ev.get(p.offerId) : null;
      rows.push(o && e ? [l.mpn, String(l.qty), o.distributor, o.sku || "", String(e.buyQty), String(e.unitPrice), String(e.extCost), String(o.stock ?? "unknown"), String(o.factoryLeadDays ?? "unknown"), o.source, o.fetchedAt, o.url || ""] : [l.mpn, String(l.qty), "UNRESOLVED", "", "", "", "", "", "", "", "", ""]);
    }
    const blob = new Blob([rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `offzy-${s.key}-plan.csv`;
    a.click();
  };
  return (
    <Card
      title={`${s.label} plan, line by line`}
      right={
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} /> I reviewed this plan
          </label>
          <button onClick={exportCsv} disabled={!approved} className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">
            Export for PO (no order placed)
          </button>
        </div>
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-slate-500">
            <tr className="border-b border-slate-200">
              {["MPN", "Need", "Distributor", "Buy qty", "Unit", "Extended", "Stock on hand", "Factory lead", "Lifecycle", "Source", "Why"].map((h) => (
                <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {s.picks.map((p) => {
              const l = m.line.get(p.lineId)!;
              const o = p.offerId ? m.offer.get(p.offerId) : null;
              const e = p.offerId ? m.ev.get(p.offerId) : null;
              return (
                <tr key={p.lineId} className="border-b border-slate-100 align-top">
                  <td className="px-2 py-2 font-mono">
                    {l.mpn}
                    {l.critical && <span className="ml-1 rounded bg-rose-50 px-1 text-[10px] text-rose-700">critical</span>}
                  </td>
                  <td className="px-2 py-2">{l.qty.toLocaleString()}</td>
                  {o && e ? (
                    <>
                      <td className="px-2 py-2 font-medium">{o.distributor}</td>
                      <td className="px-2 py-2">
                        {e.buyQty.toLocaleString()}
                        {e.buyQty > l.qty && <span className="block text-[10px] text-amber-700">MOQ/multiple</span>}
                      </td>
                      <td className="px-2 py-2">{money(e.unitPrice, cur)}</td>
                      <td className="px-2 py-2 font-medium">{money(e.extCost, cur)}</td>
                      <td className={`px-2 py-2 ${e.coversQty === false ? "font-semibold text-red-600" : ""}`}>{val(o.stock)}</td>
                      <td className="px-2 py-2">{val(o.factoryLeadDays, " d")}</td>
                      <td className="px-2 py-2">{o.lifecycle || <span className="text-slate-400">not published</span>}</td>
                      <td className="px-2 py-2">
                        <SourceCell o={o} />
                      </td>
                      <td className="px-2 py-2 text-slate-500">{p.reason}</td>
                    </>
                  ) : (
                    <td colSpan={9} className="px-2 py-2 font-medium text-red-600">
                      Unresolved: no verified offer. The agent will not substitute a part without engineering and buyer approval.
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[11px] text-slate-500">
        Factory lead time is the seller&apos;s published figure, not a delivery date. Stock on hand is not reserved. Purchasing is your decision: this tool exports a plan and places no orders.
      </p>
    </Card>
  );
}

function OffersTable({ res }: { res: RunResult }) {
  const m = useMaps(res);
  const cur = res.assumptions.currency;
  const chosen = new Set(res.strategies.find((s) => s.key === res.recommended)!.picks.map((p) => p.offerId));
  return (
    <Card title="Every offer found, per BOM line">
      <div className="space-y-4">
        {res.lines.map((l) => {
          const os = res.offers.filter((o) => o.lineId === l.id).sort((a, b) => (m.ev.get(a.id)?.extCost ?? 1e18) - (m.ev.get(b.id)?.extCost ?? 1e18));
          return (
            <div key={l.id}>
              <p className="text-sm font-semibold">
                <span className="font-mono">{l.mpn}</span> <span className="font-normal text-slate-500">× {l.qty.toLocaleString()} · {os.length} offer(s)</span>
              </p>
              {os.length === 0 ? (
                <p className="text-xs text-red-600">No offers found at any connected source.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="mt-1 w-full text-xs">
                    <thead className="text-left text-slate-400">
                      <tr>
                        {["Distributor", "SKU", "Stock", "MOQ / mult", "Lead", "Buy qty", "Unit", "Extended", "Notes", "Source"].map((h) => (
                          <th key={h} className="px-2 py-1 font-medium">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {os.map((o) => {
                        const e = m.ev.get(o.id)!;
                        return (
                          <tr key={o.id} className={`border-t border-slate-100 ${chosen.has(o.id) ? "bg-indigo-50" : ""}`}>
                            <td className="px-2 py-1 font-medium">{o.distributor}</td>
                            <td className="px-2 py-1 font-mono text-[10px]">{o.sku || "–"}</td>
                            <td className="px-2 py-1">{val(o.stock)}</td>
                            <td className="px-2 py-1">
                              {o.moq ?? "?"} / {o.multiple ?? "?"}
                            </td>
                            <td className="px-2 py-1">{val(o.factoryLeadDays, " d")}</td>
                            <td className="px-2 py-1">{e.buyQty.toLocaleString()}</td>
                            <td className="px-2 py-1">{money(e.unitPrice, cur)}</td>
                            <td className="px-2 py-1">{money(e.extCost, cur)}</td>
                            <td className="px-2 py-1 text-[10px] text-slate-500">{e.notes.join(" · ")}</td>
                            <td className="px-2 py-1">
                              <SourceCell o={o} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Checks({ res }: { res: RunResult }) {
  const color = { pass: "bg-emerald-50 text-emerald-700", fixed: "bg-sky-50 text-sky-700", flag: "bg-amber-50 text-amber-800" };
  return (
    <Card title="Self-verification: each check recomputes from raw data">
      <ul className="divide-y divide-slate-100">
        {res.checks.map((c) => (
          <li key={c.id} className="flex gap-3 py-2 text-sm">
            <span className={`h-fit w-16 shrink-0 rounded px-2 py-0.5 text-center text-xs font-semibold uppercase ${color[c.status]}`}>{c.status}</span>
            <div>
              <p className="font-medium">{c.check}</p>
              <p className="text-xs text-slate-600">{c.detail}</p>
            </div>
          </li>
        ))}
      </ul>
      {res.recommendation.verifierNotes.length > 0 && (
        <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
          <p className="font-semibold text-slate-700">Claude output verifier</p>
          {res.recommendation.verifierNotes.map((n, i) => (
            <p key={i}>{n}</p>
          ))}
        </div>
      )}
    </Card>
  );
}

function Bias({ res }: { res: RunResult }) {
  return (
    <Card title="Bias test: identical commercial facts must give identical rankings">
      <p className="mb-3 text-xs text-slate-600">
        The agent re-runs all three strategies with distributor identities hidden, renamed, tagged with different countries, and with offers in a different order. A pass means every pick (compared by price, stock, lead time, MOQ, multiple and lifecycle) and every total is unchanged. The agent processes no personal data and never scores people.
      </p>
      <ul className="divide-y divide-slate-100">
        {res.bias.map((b, i) => (
          <li key={i} className="flex gap-3 py-2 text-sm">
            <span className={`h-fit w-14 shrink-0 rounded px-2 py-0.5 text-center text-xs font-semibold uppercase ${b.passed ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{b.passed ? "pass" : "fail"}</span>
            <div>
              <p className="font-medium">{b.name}</p>
              <p className="text-xs text-slate-600">
                {b.description}. {b.detail}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Audit({ res }: { res: RunResult }) {
  const c: Record<string, string> = {
    memory: "bg-violet-50 text-violet-700",
    research: "bg-sky-50 text-sky-700",
    analyse: "bg-slate-100 text-slate-700",
    simulate: "bg-indigo-50 text-indigo-700",
    "self-check": "bg-emerald-50 text-emerald-700",
    "bias-test": "bg-amber-50 text-amber-800",
    recommend: "bg-rose-50 text-rose-700",
  };
  return (
    <Card title="Audit trail: what the agent researched, checked and changed">
      <ol className="space-y-1.5 font-mono text-xs">
        {res.audit.map((a, i) => (
          <li key={i} className="flex gap-2">
            <span className="shrink-0 text-slate-400">{new Date(a.t).toLocaleTimeString()}</span>
            <span className={`h-fit w-20 shrink-0 rounded px-1.5 text-center ${c[a.step]}`}>{a.step}</span>
            <span className="text-slate-700">{a.msg}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
