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
};

export type Assumptions = {
  freightPerOrder: number; // in display currency, per distributor order
  stockoutCostPerDay: number; // in display currency, per critical line per day of lead time
  currency: string; // display currency
  fxToDisplay: Record<string, number>; // multiply source currency by this to get display currency
  maxOfferAgeMinutes: number;
};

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
  concentration: { distributor: string; share: number }[];
};

export type CheckResult = {
  id: string;
  check: string;
  status: "pass" | "fixed" | "flag";
  detail: string;
};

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
  modes: { mouser: string; nexar: string; claude: string };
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
  bias: BiasCase[];
  audit: AuditEntry[];
  assumptions: Assumptions;
};
