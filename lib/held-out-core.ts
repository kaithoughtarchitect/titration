// Titration MCP — the held-out split (PURE, import-free, offline-tested).
//
// THE GAP THIS CLOSES: a loop that grades every turn on the same cases can learn those
// cases. The failure rate falls, the verdict passes, and the change does nothing on an
// input it has not seen. The defence is a slice of the corpus the Player does not read
// while it works out a change, whose rate is reported on its own and has to move too.
//
// The ENGINE draws the slice, not the Player: a Player that picks its own held-out cases
// can pick the easy ones. The draw is a pure function of a seed and the case ids (no clock,
// no randomness in here), stratified by mode so every mode sits on both sides, and never
// looks at a grade — a slice chosen by score would improve on a re-run by chance alone.
// The SEED is made by the caller's I/O layer and is not the Player's to choose: a seed the
// Player could compute (the rubric hash, say) would let it re-word the rubric or rename ids
// offline until the slice came out the way it wanted.

export const HELD_OUT_SHARE = { min: 0.05, max: 0.5, default: 0.2 } as const;
/** Fewer scorable held-out rows than this on either side: the slice is reported, never gated on. */
export const HELD_OUT_MIN_GATE_N = 10;

export interface SplitCase { id: string; mode: string }
export interface SplitRate { rate: number; n: number }
export interface SplitRates { train: SplitRate; held_out: SplitRate }

export interface HeldOutDraw {
  share: number;
  seed: string;
  held_out_ids: string[]; // sorted
  cases: number; // distinct case ids the draw was made over
}

const round4 = (x: number) => Number(x.toFixed(4));

// FNV-1a, then a mixing step so ids that differ in one character land far apart.
// Sequential ids ("case-1", "case-2") would otherwise sort in a visible pattern.
export function caseHash(seed: string, id: string): number {
  const text = `${seed}\u0000${id}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function parseHeldOutShare(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < HELD_OUT_SHARE.min || value > HELD_OUT_SHARE.max) {
    throw new Error(`held_out_share must be a number between ${HELD_OUT_SHARE.min} and ${HELD_OUT_SHARE.max}`);
  }
  return value;
}

/** 0-based indices of rows with no usable id (first 20). A split is keyed on case id, so every row needs one. */
export function rowsWithoutId(rows: { id?: string | null }[]): number[] {
  const missing: number[] = [];
  (rows ?? []).forEach((row, index) => {
    if ((typeof row?.id !== "string" || !row.id.trim()) && missing.length < 20) missing.push(index);
  });
  return missing;
}

// Rows that share an id are the same case (replicate captures of it) and move together.
// Within each mode: order by hash, hold back round(share × count), and never the whole
// mode — a mode with one case stays on the train side.
export function drawHeldOut(cases: SplitCase[], share: number, seed: string): HeldOutDraw {
  const byMode = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const c of cases ?? []) {
    const id = String(c?.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const mode = c.mode || "all";
    byMode.set(mode, [...(byMode.get(mode) ?? []), id]);
  }
  const held: string[] = [];
  for (const ids of byMode.values()) {
    const ordered = [...ids].sort((a, b) => caseHash(seed, a) - caseHash(seed, b) || (a < b ? -1 : a > b ? 1 : 0));
    const take = Math.min(Math.round(share * ordered.length), ordered.length - 1);
    held.push(...ordered.slice(0, Math.max(take, 0)));
  }
  return { share, seed, held_out_ids: held.sort(), cases: seen.size };
}

export function splitRates(rows: { id: string; verdict: string | null }[], heldOutIds: readonly string[]): SplitRates {
  const held = new Set(heldOutIds);
  const tally = (side: boolean): SplitRate => {
    const rs = (rows ?? []).filter((r) => (r.verdict === "pass" || r.verdict === "fail") && held.has(r.id.trim()) === side);
    return { rate: rs.length ? round4(rs.filter((r) => r.verdict === "fail").length / rs.length) : 0, n: rs.length };
  };
  return { train: tally(false), held_out: tally(true) };
}

// At the baseline nothing has been tuned yet, so the two sides are the same population
// and their rates should agree. A gap wider than two standard errors of the difference
// means the draw landed unevenly, and a later held-out reading inherits that offset.
export function splitBalance(rates: SplitRates): { gap: number; tolerance: number; uneven: boolean } {
  const { train, held_out } = rates;
  const n = train.n + held_out.n;
  if (train.n === 0 || held_out.n === 0) return { gap: 0, tolerance: 0, uneven: false };
  const pooled = (train.rate * train.n + held_out.rate * held_out.n) / n;
  const tolerance = 2 * Math.sqrt(pooled * (1 - pooled) * (1 / train.n + 1 / held_out.n));
  const gap = held_out.rate - train.rate;
  return { gap: round4(gap), tolerance: round4(tolerance), uneven: Math.abs(gap) > tolerance };
}

export interface HeldOutReading {
  baseline: SplitRates;
  candidate: SplitRates;
  train_delta: number; // candidate − baseline failure rate on the tuned side (negative = improved)
  held_out_delta: number; // the same, on the slice the Player did not read
  gated: boolean; // both held-out sides have at least min_gate_n scorable rows
  generalizes: boolean | null; // null when not gated; true when the held-out rate fell
  min_gate_n: number;
}

export function readHeldOut(baseline: SplitRates, candidate: SplitRates, minGateN: number = HELD_OUT_MIN_GATE_N): HeldOutReading {
  const held_out_delta = round4(candidate.held_out.rate - baseline.held_out.rate);
  const gated = baseline.held_out.n >= minGateN && candidate.held_out.n >= minGateN;
  return {
    baseline,
    candidate,
    train_delta: round4(candidate.train.rate - baseline.train.rate),
    held_out_delta,
    gated,
    generalizes: gated ? held_out_delta < 0 : null,
    min_gate_n: minGateN,
  };
}

function isSplitRate(value: unknown): value is SplitRate {
  return !!value && typeof value === "object"
    && Number.isFinite((value as SplitRate).rate) && Number.isFinite((value as SplitRate).n);
}

// min_gate_n is frozen with the split: how many scorable held-out rows both sides need
// before the slice can block a pass. A later verify cannot raise it to switch the gate off.
export interface StoredSplit extends HeldOutDraw { rates: SplitRates; min_gate_n: number }

/** Throws when a stored split is not readable; the caller refuses rather than grading without the gate. */
export function parseStoredSplit(value: unknown): StoredSplit {
  const v = value as Partial<StoredSplit> | null;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("split must be an object");
  if (!Array.isArray(v.held_out_ids) || v.held_out_ids.some((id) => typeof id !== "string") || v.held_out_ids.length === 0) {
    throw new Error("split.held_out_ids must be a non-empty array of strings");
  }
  if (!v.rates || !isSplitRate(v.rates.train) || !isSplitRate(v.rates.held_out)) {
    throw new Error("split.rates must carry train and held_out rates");
  }
  if (typeof v.share !== "number" || typeof v.seed !== "string") throw new Error("split.share and split.seed are required");
  return {
    share: v.share,
    seed: v.seed,
    held_out_ids: [...v.held_out_ids],
    cases: Number.isFinite(v.cases) ? Number(v.cases) : v.held_out_ids.length,
    min_gate_n: Number.isFinite(v.min_gate_n) && Number(v.min_gate_n) >= 1 ? Number(v.min_gate_n) : HELD_OUT_MIN_GATE_N,
    rates: { train: { ...v.rates.train }, held_out: { ...v.rates.held_out } },
  };
}
