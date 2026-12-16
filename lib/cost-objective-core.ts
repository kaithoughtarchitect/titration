// Titration MCP — cost as the goal (PURE, import-free, offline-tested).
//
// THE GAP THIS CLOSES: the engine could only confirm one kind of win, a failure rate that
// fell. A change that keeps the quality and halves the bill had no verdict: on a system
// that already works, establish_baseline refuses (nothing fails, so nothing reproduces)
// and verify can only say "no improvement".
//
// A baseline can instead be established with objective "cost". Each row then carries the
// declared cost of producing it, in one unit the Player keeps the same throughout
// (currency, tokens, seconds — the engine never interprets it, and never runs the Player's
// code to measure it). The verdict passes when the cost fell by more than its own
// run-to-run spread AND the failure rate did not rise: the quality gates still run in
// full, they just guard the result where before they defined it.

export const COST_DEFAULTS = { min_cost_drop: 0.05, cost_hold_pp: 0.05 } as const;

export interface CostRowLike { cost?: unknown; capture?: string | null }

export interface CostLabeling {
  priced: number;
  unpriced: number;
  partial: boolean; // some rows priced, some not — the mean would cover a different population than the rate
  unpriced_indices: number[]; // first 20
  invalid_indices: number[]; // rows whose cost is present but not a finite, non-negative number (first 20)
}

export function checkCostLabeling(rows: CostRowLike[]): CostLabeling {
  const unpriced_indices: number[] = [];
  const invalid_indices: number[] = [];
  let priced = 0;
  let unpriced = 0;
  (rows ?? []).forEach((row, index) => {
    const cost = row?.cost;
    if (cost === undefined || cost === null) {
      unpriced++;
      if (unpriced_indices.length < 20) unpriced_indices.push(index);
    } else if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) {
      if (invalid_indices.length < 20) invalid_indices.push(index);
    } else {
      priced++;
    }
  });
  return { priced, unpriced, partial: priced > 0 && unpriced > 0, unpriced_indices, invalid_indices };
}

export interface CostStats {
  mean: number; // mean declared cost per row, over every row shipped (graded or not — it was all spent)
  n: number;
  band: number | null; // (max − min of per-capture means) / mean, when rows carry ≥2 capture labels; else null
}

const round6 = (x: number) => Number(x.toFixed(6));
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** null when no row is priced. Callers refuse a partially priced corpus before reaching here. */
export function computeCostStats(rows: CostRowLike[]): CostStats | null {
  const priced = (rows ?? []).filter((r) => typeof r?.cost === "number" && Number.isFinite(r.cost) && (r.cost as number) >= 0);
  if (priced.length === 0) return null;
  const overall = mean(priced.map((r) => r.cost as number));
  const byCapture = new Map<string, number[]>();
  for (const row of priced) {
    const label = typeof row.capture === "string" ? row.capture.trim() : "";
    if (label) byCapture.set(label, [...(byCapture.get(label) ?? []), row.cost as number]);
  }
  let band: number | null = null;
  if (byCapture.size >= 2 && overall > 0) {
    const means = [...byCapture.values()].map(mean);
    band = round6((Math.max(...means) - Math.min(...means)) / overall);
  }
  return { mean: round6(overall), n: priced.length, band };
}

export interface CostComparison {
  baseline_mean: number;
  candidate_mean: number;
  change: number; // candidate / baseline − 1 (negative = cheaper)
  band: number; // the wider of the two sides' own run-to-run spread, as a share of the mean (0 when unmeasured)
  required_drop: number; // what a saving has to exceed: max(min_cost_drop, band)
  cheaper: boolean; // the cost fell by more than required_drop
  dearer: boolean; // the cost rose by more than required_drop
}

export function compareCost(baseline: CostStats, candidate: CostStats, minDrop: number = COST_DEFAULTS.min_cost_drop): CostComparison {
  const band = Math.max(baseline.band ?? 0, candidate.band ?? 0);
  const required_drop = Math.max(minDrop, band);
  const change = baseline.mean > 0 ? candidate.mean / baseline.mean - 1 : 0;
  return {
    baseline_mean: baseline.mean,
    candidate_mean: candidate.mean,
    change: round6(change),
    band: round6(band),
    required_drop: round6(required_drop),
    cheaper: baseline.mean > 0 && -change > required_drop,
    dearer: baseline.mean > 0 && change > required_drop,
  };
}

export function parseObjective(value: unknown): "quality" | "cost" {
  if (value === undefined || value === null || value === "quality") return "quality";
  if (value === "cost") return "cost";
  throw new Error("objective must be 'quality' or 'cost'");
}

/** Throws when a stored cost block is not readable. */
export function parseStoredCost(value: unknown): CostStats {
  const v = value as Partial<CostStats> | null;
  if (!v || typeof v !== "object" || !Number.isFinite(v.mean) || !Number.isFinite(v.n)) {
    throw new Error("cost must carry a numeric mean and n");
  }
  return { mean: Number(v.mean), n: Number(v.n), band: Number.isFinite(v.band) ? Number(v.band) : null };
}
