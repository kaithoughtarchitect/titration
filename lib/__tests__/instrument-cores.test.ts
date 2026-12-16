// Titration MCP — the pure cores behind the baseline instrument (no network, no DB, $0):
// held-out-core, capture-fingerprint-core, corpus-selection-core, hard-check-core,
// cost-objective-core, baseline-instrument-core.
// Run: npx tsx lib/__tests__/instrument-cores.test.ts

import { caseHash, drawHeldOut, parseHeldOutShare, readHeldOut, rowsWithoutId, splitBalance, splitRates, parseStoredSplit } from "../held-out-core";
import { compareFingerprints, normalizeFingerprint } from "../capture-fingerprint-core";
import { distinctCaptureLabels, parseCorpusSelection, selectionRefusal, selectionWarning } from "../corpus-selection-core";
import { applyFrozenExpected, freezeExpected, usesExpected } from "../hard-check-core";
import { checkHolds, decideByChecks, parseHardChecks, rowsUnfitForChecks, type CheckableRow, type HardCheck } from "../hard-check-core";
import { checkCostLabeling, compareCost, computeCostStats, parseObjective } from "../cost-objective-core";
import { buildInstrument, parseStoredInstrument } from "../baseline-instrument-core";

let failures = 0;
let total = 0;
function check(name: string, cond: boolean, detail = "") {
  total++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  — ${detail}`}`);
  if (!cond) failures++;
}
function throws(run: () => unknown, pattern: RegExp): boolean {
  try {
    run();
    return false;
  } catch (error) {
    return pattern.test(error instanceof Error ? error.message : String(error));
  }
}

// ── held-out split ───────────────────────────────────────────────────────────
{
  const cases = [
    ...Array.from({ length: 40 }, (_, i) => ({ id: `a-${i}`, mode: "alpha" })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `b-${i}`, mode: "beta" })),
    { id: "solo", mode: "gamma" },
  ];
  const draw = drawHeldOut(cases, 0.2, "seed-1");
  const count = (prefix: string) => draw.held_out_ids.filter((id) => id.startsWith(prefix)).length;
  check("each mode gives up its own share", count("a-") === 8 && count("b-") === 2, JSON.stringify(draw.held_out_ids));
  check("a mode with one case is never held back whole", !draw.held_out_ids.includes("solo"));
  check("the draw is repeatable", JSON.stringify(drawHeldOut([...cases].reverse(), 0.2, "seed-1")) === JSON.stringify(draw));
  check("another seed draws another slice", JSON.stringify(drawHeldOut(cases, 0.2, "seed-2").held_out_ids) !== JSON.stringify(draw.held_out_ids));
  check("replicate rows of one case count once", drawHeldOut([...cases, ...cases], 0.2, "seed-1").cases === 51);
  check("the ids come back sorted", JSON.stringify([...draw.held_out_ids].sort()) === JSON.stringify(draw.held_out_ids));
  const sequential = drawHeldOut(Array.from({ length: 100 }, (_, i) => ({ id: `case-${i}`, mode: "all" })), 0.2, "s").held_out_ids
    .map((id) => Number(id.slice(5)));
  check("sequential ids are not held back in a block", Math.max(...sequential) - Math.min(...sequential) > 40, sequential.join(","));
  check("a tiny corpus can leave nothing to hold back", drawHeldOut([{ id: "x", mode: "all" }], 0.5, "s").held_out_ids.length === 0);
  check("the hash is a stable unsigned integer", caseHash("s", "x") === caseHash("s", "x") && caseHash("s", "x") >= 0 && caseHash("s", "x") !== caseHash("s", "y"));
  check("share bounds are enforced", parseHeldOutShare(undefined) === undefined && parseHeldOutShare(0.2) === 0.2 && throws(() => parseHeldOutShare(0.01), /between/) && throws(() => parseHeldOutShare("0.2"), /between/));
  check("rows without an id are found", JSON.stringify(rowsWithoutId([{ id: "a" }, {}, { id: " " }])) === "[1,2]");

  const rows = [
    { id: "h1", verdict: "fail" }, { id: "h2", verdict: "pass" }, { id: "h3", verdict: null },
    { id: "rest-1", verdict: "fail" }, { id: "rest-2", verdict: "fail" }, { id: "rest-3", verdict: "fail" }, { id: "rest-4", verdict: "pass" },
  ];
  const rates = splitRates(rows, ["h1", "h2", "h3"]);
  check("rates count scorable rows on each side", rates.held_out.n === 2 && rates.held_out.rate === 0.5 && rates.train.n === 4 && rates.train.rate === 0.75, JSON.stringify(rates));
  const even = splitBalance({ train: { rate: 0.5, n: 80 }, held_out: { rate: 0.55, n: 20 } });
  const uneven = splitBalance({ train: { rate: 0.3, n: 80 }, held_out: { rate: 0.8, n: 20 } });
  check("a small gap between the sides is chance", !even.uneven);
  check("a wide gap between the sides is flagged", uneven.uneven && uneven.gap === 0.5);
  const base = { train: { rate: 0.8, n: 40 }, held_out: { rate: 0.8, n: 10 } };
  const flat = readHeldOut(base, { train: { rate: 0.2, n: 40 }, held_out: { rate: 0.8, n: 10 } });
  const moved = readHeldOut(base, { train: { rate: 0.2, n: 40 }, held_out: { rate: 0.3, n: 10 } });
  const thin = readHeldOut(base, { train: { rate: 0.2, n: 40 }, held_out: { rate: 0.8, n: 9 } });
  check("a flat held-out rate does not generalize", flat.gated && flat.generalizes === false && flat.train_delta === -0.6);
  check("a held-out rate that fell generalizes", moved.generalizes === true && moved.held_out_delta === -0.5);
  check("below the row minimum the slice does not gate", !thin.gated && thin.generalizes === null);
  check("a stored split without ids is rejected", throws(() => parseStoredSplit({ share: 0.2, seed: "s", held_out_ids: [], rates: base }), /non-empty/));
  check("a stored split round-trips", parseStoredSplit(JSON.parse(JSON.stringify({ ...draw, rates: base }))).held_out_ids.length === draw.held_out_ids.length);
}

// ── capture fingerprint ──────────────────────────────────────────────────────
{
  check("an absent or empty map is no fingerprint", normalizeFingerprint(undefined, "f") === undefined && normalizeFingerprint({}, "f") === undefined);
  check("an array is refused", throws(() => normalizeFingerprint([], "f"), /object map/));
  check("a non-string value is refused", throws(() => normalizeFingerprint({ a: 1 }, "f"), /must be a string/));
  check("too many entries are refused", throws(() => normalizeFingerprint(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"])), "f"), /maximum is 32/));
  check("an over-long value is refused", throws(() => normalizeFingerprint({ a: "x".repeat(257) }, "f"), /at most 256/));
  const drift = compareFingerprints({ script: "1", corpus: "2", lock: "3" }, { script: "1", corpus: "9", model: "m" });
  check("changed, missing and added names are told apart", drift.changed.join() === "corpus" && drift.missing.join() === "lock" && drift.added.join() === "model" && drift.drifted);
  check("an added name alone is not drift", !compareFingerprints({ a: "1" }, { a: "1", b: "2" }).drifted);
}

// ── corpus selection ─────────────────────────────────────────────────────────
{
  check("selection values are validated", parseCorpusSelection(undefined) === undefined && parseCorpusSelection("representative") === "representative" && throws(() => parseCorpusSelection("x"), /must be one of/));
  check("capture labels are counted distinct and trimmed", distinctCaptureLabels([{ capture: "a" }, { capture: " a " }, { capture: "b" }, {}]) === 2);
  check("failure-selected needs two captures", !!selectionRefusal("failure_selected", 1) && !!selectionRefusal("failure_selected", 0) && selectionRefusal("failure_selected", 2) === null);
  check("other declarations are never refused", selectionRefusal("representative", 0) === null && selectionRefusal(undefined, 0) === null);
  check("an undeclared corpus failing everywhere is warned", selectionWarning({ selection: undefined, captureLabels: 0, rate: 0.95 }) !== "");
  check("a declared or replicated corpus is not warned", selectionWarning({ selection: "representative", captureLabels: 0, rate: 1 }) === "" && selectionWarning({ selection: undefined, captureLabels: 2, rate: 1 }) === "" && selectionWarning({ selection: undefined, captureLabels: 0, rate: 0.6 }) === "");
}

// ── deterministic checks ─────────────────────────────────────────────────────
{
  const row = { output: '  {"result":{"label":"Refund  Request","n":3,"ok":true}}  ', record: "tests: 12 passed, 0 failed", expected: "refund request" };
  const holds = (c: Partial<HardCheck> & { kind: HardCheck["kind"] }, r: CheckableRow = row) => checkHolds({ target: "output", ...c }, r);
  check("json_valid accepts JSON and rejects prose", holds({ kind: "json_valid" }) && !holds({ kind: "json_valid" }, { ...row, output: "Sure! {}" }));
  check("contains and not_contains are opposites", holds({ kind: "contains", value: "Refund" }) && !holds({ kind: "not_contains", value: "Refund" }) && !holds({ kind: "contains", value: "refund" }) && holds({ kind: "contains", value: "refund", case_insensitive: true }));
  check("a check can read the record", holds({ kind: "matches", value: "\\b0 failed\\b", target: "record" }) && holds({ kind: "not_matches", value: "[1-9]\\d* failed", target: "record" }));
  check("equals_expected reads a JSON field, ignoring spacing and optionally case", holds({ kind: "equals_expected", field: "result.label", case_insensitive: true }) && !holds({ kind: "equals_expected", field: "result.label" }));
  check("equals_expected compares numbers and booleans as text", holds({ kind: "equals_expected", field: "result.n" }, { ...row, expected: "3" }) && holds({ kind: "equals_expected", field: "result.ok" }, { ...row, expected: "true" }));
  check("a missing field or unparseable text does not equal anything", !holds({ kind: "equals_expected", field: "result.absent" }) && !holds({ kind: "equals_expected", field: "a" }, { ...row, output: "not json" }) && !holds({ kind: "equals_expected", field: "result" }));
  check("equals_expected without a field compares the whole text", holds({ kind: "equals_expected" }, { output: " yes\n", expected: "yes" }));

  const failOnly = parseHardChecks({ checks: [{ kind: "json_valid" }, { kind: "not_contains", value: "error" }] })!;
  const both = parseHardChecks({ decides: "both", checks: [{ kind: "equals_expected" }] })!;
  check("decides defaults to fail_only and target to output", failOnly.decides === "fail_only" && failOnly.checks[0]!.target === "output");
  check("fail_only: a failing row is decided, a passing row goes on", decideByChecks(failOnly, { output: "oops" }) === "fail" && decideByChecks(failOnly, { output: '{"error":1}' }) === "fail" && decideByChecks(failOnly, { output: "{}" }) === null);
  check("both: every row is decided", decideByChecks(both, { output: "a", expected: "a" }) === "pass" && decideByChecks(both, { output: "a", expected: "b" }) === "fail");
  check("no check set decides nothing", decideByChecks(undefined, { output: "x" }) === null && parseHardChecks(undefined) === undefined);
  check("an unknown kind is refused", throws(() => parseHardChecks({ checks: [{ kind: "runs" }] }), /kind must be one of/));
  check("an empty or oversized list is refused", throws(() => parseHardChecks({ checks: [] }), /non-empty/) && throws(() => parseHardChecks({ checks: Array.from({ length: 9 }, () => ({ kind: "json_valid" })) }), /maximum is 8/));
  check("a missing value and a stray value are refused", throws(() => parseHardChecks({ checks: [{ kind: "contains" }] }), /value must be/) && throws(() => parseHardChecks({ checks: [{ kind: "json_valid", value: "x" }] }), /not used/));
  check("an over-long or invalid pattern is refused", throws(() => parseHardChecks({ checks: [{ kind: "matches", value: "a".repeat(501) }] }), /1 to 500/) && throws(() => parseHardChecks({ checks: [{ kind: "matches", value: "[" }] }), /not a valid regular expression/));
  check("field is only for equals_expected", throws(() => parseHardChecks({ checks: [{ kind: "contains", value: "x", field: "a" }] }), /only used by/));
  const key = freezeExpected([{ id: " a ", expected: "yes" }, { id: "b", expected: "no" }, { id: "a", expected: "yes" }]);
  check("expected values are frozen by trimmed case id", JSON.stringify(key) === JSON.stringify({ a: "yes", b: "no" }) && usesExpected(both) && !usesExpected(failOnly) && !usesExpected(undefined));
  check("one case cannot have two expected values, and needs an id", throws(() => freezeExpected([{ id: "a", expected: "x" }, { id: "a", expected: "y" }]), /two different/) && throws(() => freezeExpected([{ expected: "x" }]), /needs an `id`/));
  const applied = applyFrozenExpected([{ id: "a", output: "1" }, { id: "b", output: "2", expected: "no" }], key);
  check("later rows take the frozen value", applied[0]!.expected === "yes" && applied[1]!.expected === "no");
  check("a disagreeing or unknown row is refused", throws(() => applyFrozenExpected([{ id: "a", expected: "maybe" }], key), /differs from the one frozen/) && throws(() => applyFrozenExpected([{ id: "zz" }], key), /not a case this baseline froze/) && throws(() => applyFrozenExpected([{}], key), /has no id/));
  check("a parsed set survives a JSON round trip", JSON.stringify(parseHardChecks(JSON.parse(JSON.stringify(failOnly)))) === JSON.stringify(failOnly));
  check("rows missing a field the checks read are found", rowsUnfitForChecks(both, [{ output: "a", expected: "a" }, { output: "b" }])?.indices.join() === "1" && rowsUnfitForChecks(parseHardChecks({ checks: [{ kind: "contains", value: "x", target: "record" }] }), [{ output: "a" }])?.field === "record" && rowsUnfitForChecks(failOnly, [{ output: "a" }]) === null);
}

// ── cost ─────────────────────────────────────────────────────────────────────
{
  const labeling = checkCostLabeling([{ cost: 1 }, {}, { cost: -2 }, { cost: Number.NaN }, { cost: "3" }, { cost: 0 }]);
  check("priced, unpriced and invalid rows are told apart", labeling.priced === 2 && labeling.unpriced === 1 && labeling.partial && labeling.invalid_indices.join() === "2,3,4" && labeling.unpriced_indices.join() === "1", JSON.stringify(labeling));
  check("an unpriced corpus is not partial", !checkCostLabeling([{}, {}]).partial && computeCostStats([{}, {}]) === null);
  const single = computeCostStats([{ cost: 2 }, { cost: 4 }])!;
  check("the mean covers every priced row; no band without captures", single.mean === 3 && single.n === 2 && single.band === null);
  const two = computeCostStats([{ cost: 8, capture: "a" }, { cost: 12, capture: "a" }, { cost: 10, capture: "b" }, { cost: 14, capture: "b" }])!;
  check("the band is the spread of per-capture means over the mean", two.mean === 11 && Math.abs(two.band! - 2 / 11) < 1e-5, JSON.stringify(two));
  const cheaper = compareCost({ mean: 10, n: 20, band: null }, { mean: 7, n: 20, band: null });
  check("a clear saving is cheaper", cheaper.cheaper && !cheaper.dearer && cheaper.change === -0.3 && cheaper.required_drop === 0.05);
  const within = compareCost({ mean: 10, n: 20, band: null }, { mean: 9.7, n: 20, band: null });
  check("a saving under the minimum is neither", !within.cheaper && !within.dearer);
  const banded = compareCost({ mean: 10, n: 20, band: 0.4 }, { mean: 7, n: 20, band: 0.1 });
  check("the wider side's band raises what a saving must exceed", !banded.cheaper && banded.required_drop === 0.4);
  check("a rise beyond the requirement is dearer", compareCost({ mean: 10, n: 20, band: null }, { mean: 12, n: 20, band: null }).dearer);
  check("a zero-cost baseline cannot get cheaper", !compareCost({ mean: 0, n: 20, band: null }, { mean: 0, n: 20, band: null }).cheaper);
  check("objective values are validated", parseObjective(undefined) === "quality" && parseObjective("cost") === "cost" && throws(() => parseObjective("speed"), /must be/));
}

// ── the stored instrument ────────────────────────────────────────────────────
{
  check("nothing to freeze builds null", buildInstrument({}) === null && buildInstrument({ fingerprint: {} }) === null);
  const built = buildInstrument({ objective: "cost", fingerprint: { a: "1" }, selection: "representative", capture_band: 0.1, cost: { mean: 2, n: 4, band: null } })!;
  const back = parseStoredInstrument(JSON.parse(JSON.stringify(built)));
  check("a built instrument round-trips", !back.unreadable && JSON.stringify(back.instrument) === JSON.stringify(built), JSON.stringify(back));
  check("null stays null", parseStoredInstrument(null).instrument === null && !parseStoredInstrument(undefined).unreadable);
  check("checks that read expected are unreadable without the stored answers", !!parseStoredInstrument({ checks: { checks: [{ kind: "equals_expected" }] } }).unreadable && !parseStoredInstrument({ checks: { checks: [{ kind: "equals_expected" }] }, expected: { a: "x" } }).unreadable && !!parseStoredInstrument({ expected: { a: 1 } }).unreadable);
  check("a stored split keeps its gate size, defaulting for an older row", parseStoredSplit({ share: 0.2, seed: "s", held_out_ids: ["a"], rates: { train: { rate: 1, n: 4 }, held_out: { rate: 1, n: 1 } }, min_gate_n: 25 }).min_gate_n === 25 && parseStoredSplit({ share: 0.2, seed: "s", held_out_ids: ["a"], rates: { train: { rate: 1, n: 4 }, held_out: { rate: 1, n: 1 } } }).min_gate_n === 10);
  check("garbage is unreadable, never silently empty", !!parseStoredInstrument("{not json").unreadable && !!parseStoredInstrument([1]).unreadable && !!parseStoredInstrument({ checks: { checks: [{ kind: "nope" }] } }).unreadable && !!parseStoredInstrument({ objective: "speed" }).unreadable && !!parseStoredInstrument({ capture_band: -1 }).unreadable);
}

console.log(failures ? `\n${failures} of ${total} FAILED` : `\nALL PASS  (${total} checks)`);
process.exit(failures ? 1 : 0);
