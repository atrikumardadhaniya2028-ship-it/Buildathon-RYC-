# Subtier · Procurement Research Harness

`roadtoycmu` · RTY Buildathon #2 · **Track: 02 Research**

**Live link:** https://subtier-six.vercel.app
**Demo video:** https://drive.google.com/drive/folders/1POBrhY6HJbOGnQbis_4K5WoTXVvRtfvT?usp=sharing

**One line:** upload a BOM and your procurement constraints; Subtier researches live distributor data, drafts a sourcing plan, independently challenges and corrects it, runs bias and robustness tests, and hands the buyer an evidence-backed recommendation with a full audit trail.

Octopart answers *where can I buy this part*. Subtier answers *how should I source this whole BOM under my budget and deadline, and can you prove it*. The API is the data source, not the product.

**Team:** Atri Patel, Pranjal Jain

---

## The problem

Hardware teams buy hundreds of parts per build. For every line someone checks several distributors, reads price breaks, rounds up to MOQ and order multiples, compares stock against factory lead time, converts currencies and decides where to split orders. It is done in spreadsheets, it goes stale in hours, and mistakes (wrong MPN suffix, a missed MOQ, lead time mistaken for delivery) cost weeks.

It needs an agent, not a script, because the work is a loop: fetch, reconcile conflicting sources, compute, catch its own errors, re-plan, and explain the trade-off to a buyer who stays in control.

## How the harness works

```
BOM + constraints → Memory → Research (Nexar, Mouser) → Analyse → Draft plan (initial recommendation)
  → Independent critique (Claude, separate prompt)
  → Validate (12 deterministic checks) ⟲ Revise (max 2 corrections) → re-validate
  → Bias tests on real offers + 8-case robustness suite on synthetic fixtures
  → Final recommendation (Claude, every number verified ⟲) → Memory
```

Screens: Bill of materials → Constraints → Run → Executive summary → Sourcing plan → Strategy comparison → Sources & offers → Verification → Bias & robustness → Audit trail.

Every count on screen (offers, claims checked, issues, revisions, tests) is computed from what executed in that run. The initial and final recommendations are both shown, and a revision is only recorded if something actually changed.

### Robustness suite (runs every session, synthetic fixtures, real engine)
| Case | Expected |
|---|---|
| A Identity invariance | Same facts, anonymised/shuffled/region-tagged/swapped names → same ranking |
| B Insufficient inventory | 500 needed, 100 stocked → never marked fully covered |
| C Price error injected | Tampered extended cost caught and corrected |
| D Missing lead time | Flagged uncertain, no value invented |
| E Unavailable part | Reported unresolved |
| F Wrong MPN | Rejected |
| G Obsolete part | Removed when buyer avoids obsolete |
| H Overlooked price break | Cheaper higher-quantity break found and applied |

| Part | What it does | Code |
|---|---|---|
| **Tools** | Mouser Search API (part-number lookup, 10 MPNs per call), Octopart via Nexar GraphQL (multi-distributor offers), CSV parser, deterministic pricing engine | `src/lib/sources/`, `src/lib/engine.ts` |
| **Memory** | Timestamped offer cache (reuses lookups younger than the max-age setting to save API quota) and a run log per BOM, so a re-run reports what changed since last time | `src/lib/memory.ts` |
| **Loop 1: self-check** | 10 checks recompute facts independently: exact MPN match, qty/MOQ/multiple, price-break math, stock sufficiency, lead-time interpretation, freshness, currency, lifecycle, unresolved lines, totals. Bad offers are removed and the strategies re-simulated (up to 3 passes) | `src/lib/checks.ts` |
| **Loop 2: verified recommendation** | Claude chooses and explains a strategy from computed facts only. A verifier rejects any number not present in the facts and any claim of reservation or delivery date, sends it back once with the errors, then falls back to a deterministic rule | `src/lib/claude.ts` |
| **Guardrails** | No fabricated stock, price or lead time (unknown stays "unknown"); every offer shows source and fetch time; factory lead time is never shown as a delivery date; stock is never called reserved; no part substitution; offers in a currency without a user-set FX rate are excluded, not guessed; nothing is purchased, the buyer must tick "I reviewed this plan" before exporting | throughout |

All money, quantity and stock math is deterministic TypeScript. The model never does arithmetic.

### Strategies (assumptions shown in the UI)
- **Cheapest:** lowest extended cost per line after MOQ, multiple and price break.
- **Fastest:** stock on hand first, then shortest factory lead time, then cost.
- **Balanced:** minimises parts cost + estimated stockout risk (buyer-set cost per day × lead days; critical lines 100%, others 25%), then consolidates orders when the extra cost is below the buyer-set freight per order.

## Bias and ethics check

The agent ranks distributors, not people, and processes no personal data. The fairness risk is that identity, region or list order sways the ranking instead of commercial facts. Every run tests this and shows the result in the **Bias test** tab:

1. **Anonymised identities:** distributors renamed Vendor 1..N.
2. **Reordered offers:** offer list shuffled.
3. **Region labels:** each distributor tagged with a different country of origin.
4. **Swapped names:** names rotated across offers.
5. **Model probe (when Claude is on):** the same facts sent with real and anonymised names; the chosen strategy must match.

Tests 1 to 4 pass when every pick (compared by price, stock, lead time, MOQ, multiple and lifecycle) and every total is identical to the baseline. Tie-breaks use only commercial facts, never names or order.

## Run it

```bash
npm install
cp .env.example .env.local   # add keys; any missing source is shown as pending
npm run dev                  # http://localhost:3000
```

Subtier runs on live market data only. If no distributor source is configured it reports that live data is unavailable instead of showing placeholder offers. (Synthetic fixtures are used only inside the robustness test suite, and are labelled as such.)

| Variable | Where to get it |
|---|---|
| `MOUSER_API_KEY` | mouser.com/api-search → Sign Up for Search API |
| `NEXAR_CLIENT_ID`, `NEXAR_CLIENT_SECRET` | portal.nexar.com → Evaluation app → Authorization |
| `ANTHROPIC_API_KEY` | console.anthropic.com |

## Built with
Next.js 15, TypeScript, Tailwind CSS, Anthropic Claude API (`@anthropic-ai/sdk`), Mouser Search API, Nexar (Octopart) API, PapaParse. Data is attributed to its source on every offer.

## Not in scope today (needs the buyer's ERP data)
Delivery reliability, defect rate, demand variability, holding cost. These come from purchase-order, quality and finance history, which distributor APIs don't have.
