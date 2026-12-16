// Titration MCP — what is frozen with a baseline besides the rubric (PURE, offline-tested).
//
// The rubric is not the whole measuring instrument. How the corpus was split, which
// deterministic checks decide a row, what the capture rig looked like, how much the
// unchanged system moves between runs, what the run cost: each of these changes what a
// later comparison means, so each is frozen with the baseline and read back by verify.
// They live together in one nullable jsonb column, `baselines.instrument` (db/003).
// NULL means the baseline froze none of them, which is every baseline made before 003.

import { normalizeFingerprint } from "./capture-fingerprint-core";
import { parseCorpusSelection, type CorpusSelection } from "./corpus-selection-core";
import { parseStoredCost, type CostStats } from "./cost-objective-core";
import { parseHardChecks, usesExpected, type HardCheckSet } from "./hard-check-core";
import { parseStoredSplit, type StoredSplit } from "./held-out-core";

export interface BaselineInstrument {
  objective?: "cost"; // absent = the default, a failure rate that has to fall
  fingerprint?: Record<string, string>; // the capture rig the Player declared
  selection?: CorpusSelection; // how the Player says the corpus was chosen
  capture_band?: number; // the unchanged system's own run-to-run spread (≥2 baseline captures)
  split?: StoredSplit; // the held-out draw and each side's baseline rate
  checks?: HardCheckSet; // deterministic checks that decide a row ahead of the panel
  expected?: Record<string, string>; // case id → expected value, frozen when a check reads `expected`
  cost?: CostStats; // declared cost per row at the baseline
}

/** null when there is nothing to freeze, so the store keeps its pre-003 column list. */
export function buildInstrument(parts: BaselineInstrument): BaselineInstrument | null {
  const out: BaselineInstrument = {};
  if (parts.objective === "cost") out.objective = "cost";
  if (parts.fingerprint && Object.keys(parts.fingerprint).length > 0) out.fingerprint = parts.fingerprint;
  if (parts.selection) out.selection = parts.selection;
  if (typeof parts.capture_band === "number" && Number.isFinite(parts.capture_band)) out.capture_band = parts.capture_band;
  if (parts.split) out.split = parts.split;
  if (parts.checks) out.checks = parts.checks;
  if (parts.expected) out.expected = parts.expected;
  if (parts.cost) out.cost = parts.cost;
  return Object.keys(out).length > 0 ? out : null;
}

export interface LoadedInstrument {
  instrument: BaselineInstrument | null;
  /** Set when a stored value could not be read. verify refuses: a gate that cannot be read is never skipped. */
  unreadable?: string;
}

// Defensive jsonb read: NEVER throws. A legacy double-encoded value arrives as a string.
// Every part goes back through the same parser that admitted it on the way in.
export function parseStoredInstrument(value: unknown): LoadedInstrument {
  if (value === undefined || value === null) return { instrument: null };
  let candidate: unknown = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value);
    } catch {
      return { instrument: null, unreadable: "instrument is an unparseable string" };
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { instrument: null, unreadable: "instrument is not an object" };
  }
  const raw = candidate as Record<string, unknown>;
  try {
    const out: BaselineInstrument = {};
    if (raw.objective !== undefined) {
      if (raw.objective !== "cost") throw new Error("objective must be 'cost' when stored");
      out.objective = "cost";
    }
    const fingerprint = normalizeFingerprint(raw.fingerprint, "fingerprint");
    if (fingerprint) out.fingerprint = fingerprint;
    const selection = parseCorpusSelection(raw.selection);
    if (selection) out.selection = selection;
    if (raw.capture_band !== undefined) {
      if (typeof raw.capture_band !== "number" || !Number.isFinite(raw.capture_band) || raw.capture_band < 0) {
        throw new Error("capture_band must be a non-negative number");
      }
      out.capture_band = raw.capture_band;
    }
    if (raw.split !== undefined) out.split = parseStoredSplit(raw.split);
    const checks = parseHardChecks(raw.checks);
    if (checks) out.checks = checks;
    if (raw.expected !== undefined) {
      const e = raw.expected;
      if (!e || typeof e !== "object" || Array.isArray(e) || Object.values(e).some((v) => typeof v !== "string")) {
        throw new Error("expected must be an object map of {case id: string}");
      }
      out.expected = { ...(e as Record<string, string>) };
    }
    if (usesExpected(checks) && !out.expected) throw new Error("checks read `expected` but no expected values are stored");
    if (raw.cost !== undefined) out.cost = parseStoredCost(raw.cost);
    return { instrument: Object.keys(out).length > 0 ? out : null };
  } catch (error) {
    return { instrument: null, unreadable: error instanceof Error ? error.message : String(error) };
  }
}
