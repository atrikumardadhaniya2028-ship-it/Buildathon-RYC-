// Shared types for the sourcing harness.

export type BomLine = {
  id: string;
  mpn: string;
  manufacturer?: string;
  description?: string;
  qty: number;
  critical: boolean;
};

export type PriceBreak = { qty: number; unitPrice: number };

export type DataMode = "live" | "sample";

export type Offer = {
  id: string;
  lineId: string;
  distributor: string; // seller name, e.g. "Mouser", "DigiKey"
  source: string; // where the data came from, e.g. "Mouser Search API"
  mode: DataMode;
  sku: string | null;
  matchedMpn: string;
  manufacturer: string | null;
  stock: number | null; // units on hand; null = unknown
  factoryLeadDays: number | null; // factory lead time, NOT delivery date
  moq: number | null;
  multiple: number | null;
  currency: string | null;
  priceBreaks: PriceBreak[];
  lifecycle: string | null;
  url: string | null;
  fetchedAt: string; // ISO timestamp when we retrieved it
  sourceUpdatedAt: string | null; // when the source says the offer was updated
  authorized: boolean | null;
  raw?: unknown; // original source fields, kept for audit
};

export type Assumptions = {
  freightPerOrder: number; // in display currency, per distributor order
  stockoutCostPerDay: number; // in display currency, per critical line per day of lead time
  currency: string; // display currency
  fxToDisplay: Record<string, number>; // multiply source currency by this to get display currency
  maxOfferAgeMinutes: number;
  budget: number | null; // total budget in display currency
  deadlineDays: number | null; // parts needed within this many days
  deliverTo: string; // delivery country (not verifiable via these APIs)
  avoidObsolete: boolean;
  authorizedOnly: boolean;
  allowPartial: boolean;
};

export type DocEvidence = {
  mpn: string;
  manufacturer: string | null;
  domain: string | null;
  status: "verified" | "partly verified" | "not found" | "skipped" | "failed";
  note: string;
  url: string | null;
  title: string | null;
  fetchedAt: string | null;
  lifecycle: { value: string; quote: string; verified: boolean } | null;
  facts: { fact: string; quote: string; verified: boolean }[];
};

export type EvalCase = { name: string; expected: string; observed: string; passed: boolean };

export type Evaluation = {
  offerId: string;
  buyQty: number; // after MOQ and multiple rounding
  unitPrice: number | null; // in display currency at buyQty
  extCost: number | null; // in display currency
  coversQty: boolean | null; // stock >= required qty; null = unknown
  priceBreakUsed: number | null;
  notes: string[];
};

export type StrategyKey = "cheapest" | "fastest" | "balanced";

export type Pick = {
  lineId: string;
  offerId: string | null; // null = unresolved
  reason: string;
};

export type Strategy = {
  key: StrategyKey;
  label: string;
  rule: string;
  picks: Pick[];
  partsCost: number;
  freightCost: number;
  stockoutRisk: number;
  total: number;
  orders: number;
  linesCovered: number;
  linesUnresolved: number;
  maxLeadDaysForShortLines: number | null;
  linesShort: number;
  linesMissingData: number;
  constraintViolations: string[];
  concentration: { distributor: string; share: number }[];
};

export type CheckResult = {
  id: string;
  check: string;
  status: "pass" | "fixed" | "flag";
  detail: string;
  claims: number; // individual facts this check re-verified
  failures: number; // facts that failed
  pass: number; // which validation pass ran it
};

export type SourceReport = { name: string; status: string; mpnsQueried: number; offers: number; cachedLookups: number; fetchedAt: string | null };

export type Revision = { kind: "offer-removed" | "pick-changed" | "strategy-changed" | "claim-rejected"; detail: string; reason: string };

export type Metrics = {
  sources: SourceReport[];
  offersRetrieved: number;
  docsResearched: number;
  docQuotesVerified: number;
  docQuotesRejected: number;
  offersUsable: number;
  claimsChecked: number;
  validationFailures: number;
  revisions: number;
  validationPasses: number;
  biasExecuted: number;
  evalExecuted: number;
  evalPassed: number;
  biasPassed: number;
  uncertainties: number;
};

export type DraftRec = { strategy: StrategyKey; total: number; picks: { mpn: string; distributor: string | null; matchedMpn: string | null; cost: number | null }[]; basis: string };

export type AuditEntry = {
  t: string;
  step: "research" | "analyse" | "simulate" | "self-check" | "bias-test" | "recommend" | "memory";
  msg: string;
};

export type BiasCase = {
  name: string;
  description: string;
  passed: boolean;
  detail: string;
};

export type RunResult = {
  runId: string;
  startedAt: string;
  finishedAt: string;
  modes: { mouser: string; nexar: string; claude: string; firecrawl: string };
  lines: BomLine[];
  offers: Offer[];
  evaluations: Evaluation[];
  strategies: Strategy[];
  recommended: StrategyKey;
  recommendation: {
    by: "claude" | "rule";
    rationale: string;
    risks: string[];
    unverified: string[];
    verifierNotes: string[];
  };
  checks: CheckResult[];
  initial: DraftRec;
  revisions: Revision[];
  metrics: Metrics;
  bias: BiasCase[];
  evalSuite: EvalCase[];
  docs: DocEvidence[];
  critique: { ran: boolean; note: string; findings: { mpn: string | null; issue: string; severity: string }[] };
  constraints: { name: string; status: "met" | "not met" | "unknown"; detail: string }[];
  audit: AuditEntry[];
  assumptions: Assumptions;
};
