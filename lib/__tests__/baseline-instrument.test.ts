// Titration MCP — what is frozen with a baseline besides the rubric, end to end through the
// real establish and verify code (no network, no DB, no model, $0).
//
// Covers the held-out split, the capture fingerprint, the corpus-selection guard, the
// deterministic checks and the cost objective: each one from the establish arguments,
// through the stored instrument (round-tripped through JSON exactly as jsonb would), to
// the verdict it produces.
//
// The judge port is an IDEAL-MODEL fake: every judge fails a row whose output starts with
// BROKEN and passes any other. It proves the gate logic, not judge behaviour.
// Run: npx tsx lib/__tests__/baseline-instrument.test.ts

import type { EstablishArgs, EstablishDependencies, OutputRow, VerifyArgs, VerifyDependencies } from "../verify";
import type { BaselineRow, NewBaseline } from "../baseline";
import type { JudgeSpec } from "../judge";
import { parseStoredInstrument } from "../baseline-instrument-core";

process.env.TITRATION_DATABASE_URL ??= "postgres://127.0.0.1:1/titration-offline-import-only";
const { verifyWithDependencies, establishWithDependencies } = await import("../verify");

let failures = 0;
let total = 0;
function check(name: string, cond: boolean, detail = "") {
  total++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  — ${detail}`}`);
  if (!cond) failures++;
}
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const panel: JudgeSpec[] = [
  { id: "judge-a", family: "openai", door: "openrouter", model: "ideal-a" },
  { id: "judge-b", family: "anthropic", door: "openrouter", model: "ideal-b" },
  { id: "judge-c", family: "google", door: "openrouter", model: "ideal-c" },
];

let panelCalls = 0;
const prompts: string[] = [];
const runPanel: EstablishDependencies["runPanel"] = async (_system, user, resolved) => {
  panelCalls++;
  prompts.push(user);
  const verdict = /<output>\s*BROKEN/.test(user) ? "fail" : "pass";
  return {
    ok: (resolved ?? []).map((j) => ({ id: j.id, family: j.family, model: j.model, json: { reasoning: "ideal", verdict, confidence: "high" } })),
    failed: [],
  };
};

let seed = "seed-under-test";
function establishDeps(inserted: NewBaseline[], instrumentColumn = true): EstablishDependencies {
  return {
    activePanel: () => panel,
    runPanel,
    insertBaseline: async (_tenant, row) => {
      inserted.push(row);
      return { baseline_id: `baseline-${inserted.length}` };
    },
    hasPerRowColumn: async () => true,
    hasInstrumentColumn: async () => instrumentColumn,
    splitSeed: () => seed,
    maybeDraftRefusalCandidate: async () => {},
    loadConfirmedReceipt: async () => { throw new Error("not used"); },
    stampUsedForBaseline: async () => ({}),
    resolveEnvJudgePanel: async () => panel,
    claimStandingPanel: async () => { throw new Error("not used"); },
  };
}

const GOAL = "the reply must not be marked as a failure";
const RUBRIC = "Fail when the reply is marked as a failure.";

async function establish(extra: Partial<EstablishArgs>, rows: OutputRow[], instrumentColumn = true) {
  const inserted: NewBaseline[] = [];
  const result = await establishWithDependencies(establishDeps(inserted, instrumentColumn), {
    tenant: "demo",
    goal: GOAL,
    rubric: RUBRIC,
    baseline_outputs: rows,
    ...extra,
  });
  return { result, inserted };
}

// The stored row as verify would load it: the instrument goes through JSON and the same
// parser the store uses, so a shape that does not survive jsonb fails here.
function stored(row: NewBaseline, id = "baseline-under-test"): BaselineRow {
  const loaded = parseStoredInstrument(row.instrument == null ? null : JSON.parse(JSON.stringify(row.instrument)));
  return {
    id,
    tenant: "demo",
    goal: row.goal,
    system_ref: null,
    corpus_ref: null,
    rubric_text: row.rubric_text,
    rubric_hash: row.rubric_hash,
    baseline_rate: row.baseline_rate,
    effective_n: row.effective_n,
    agreement: row.agreement,
    per_mode: row.per_mode,
    per_judge: row.per_judge,
    judge_panel: { source: "recorded-at-grade", resolved: [], ran: panel.map((j) => j.id), failed: [] },
    reproduced: row.reproduced,
    created_at: "2026-10-01T00:00:00.000Z",
    instrument: loaded.instrument,
    ...(loaded.unreadable ? { instrument_unreadable: loaded.unreadable } : {}),
  };
}

function verifyWith(baseline: BaselineRow, rows: OutputRow[], extra: Partial<VerifyArgs> = {}) {
  const deps: VerifyDependencies = {
    activePanel: () => panel,
    loadBaseline: async () => baseline,
    maybeDraftRefusalCandidate: async () => {},
    runPanel,
  };
  return verifyWithDependencies(deps, { tenant: "demo", baseline_id: baseline.id, candidate_outputs: rows, ...extra });
}

const cases = (n: number, output: (i: number, id: string) => string, extra: (i: number) => Partial<OutputRow> = () => ({})): OutputRow[] =>
  Array.from({ length: n }, (_, k) => {
    const id = `case-${k + 1}`;
    return { id, mode: "all", input: `question ${k + 1}`, output: output(k, id), ...extra(k) };
  });
const broken = (i: number) => `BROKEN reply ${i}`;
const fine = (i: number) => `good reply ${i}`;

// ── nothing asked for: the stored row is what it always was ──────────────────
{
  const { result, inserted } = await establish({}, cases(24, broken));
  check("a plain baseline freezes with no instrument", result.reproduced && inserted.length === 1 && inserted[0]!.instrument == null, JSON.stringify(inserted[0]?.instrument));
  check("a plain baseline reports the quality objective", result.objective === "quality");
  check("a single-capture corpus that fails everywhere is warned about selection", /picked because\s+they failed/.test(result.reason.replace(/\n/g, " ")), result.reason);
  const v = await verifyWith(stored(inserted[0]!), cases(24, fine));
  check("a plain verify still passes a real improvement", v.passed && v.held_out === null && v.cost === null && v.capture_drift === null && v.objective === "quality", v.reason);
}
{
  panelCalls = 0;
  const message = await refusal(() => establish({ fingerprint: { rig: "a" } }, cases(24, broken), false));
  check("an instrument feature on a database without the column refuses before grading", /db\/003/.test(message) && panelCalls === 0, `${message} calls=${panelCalls}`);
  const { inserted } = await establish({}, cases(24, broken, (i) => ({ capture: i < 12 ? "run-1" : "run-2" })), false);
  check("without the column, what the engine records on its own is simply not stored", inserted.length === 1 && inserted[0]!.instrument == null);
}

// ── held-out split ───────────────────────────────────────────────────────────
{
  const rows = cases(60, broken);
  const first = await establish({ held_out_share: 0.25, retain_rows: true }, rows);
  const again = await establish({ held_out_share: 0.25 }, [...rows].reverse());
  const held = first.result.held_out!;
  check("the engine holds back the requested share", held.held_out_ids.length === 15 && held.cases === 60, JSON.stringify(held.held_out_ids.length));
  check("the draw does not depend on row order", JSON.stringify(held.held_out_ids) === JSON.stringify(again.result.held_out!.held_out_ids));
  seed = "another-seed";
  const reseeded = await establish({ held_out_share: 0.25 }, rows);
  seed = "seed-under-test";
  check("the slice depends on the engine's seed, which is stored, and not on the rubric", held.seed === "seed-under-test" && JSON.stringify(reseeded.result.held_out!.held_out_ids) !== JSON.stringify(held.held_out_ids));
  check("the gate size is frozen with the split", first.inserted[0]!.instrument!.split!.min_gate_n === 10);
  check("each side's baseline rate is reported", held.rates.train.n === 45 && held.rates.held_out.n === 15 && held.rates.held_out.rate === 1 && held.gated);
  const retained = first.inserted[0]!.per_row ?? [];
  check("retained row grades leave the held-out cases out", retained.length === 45 && !retained.some((r) => held.held_out_ids.includes(r.id)), String(retained.length));
  check("the reason tells the Player which cases not to read", first.result.reason.includes("held_out.held_out_ids"));

  const baseline = stored(first.inserted[0]!);
  const heldSet = new Set(held.held_out_ids);
  const fitted = await verifyWith(baseline, cases(60, (i, id) => (heldSet.has(id) ? broken(i) : fine(i))));
  check(
    "an improvement confined to the cases that were read does not pass",
    !fitted.passed && fitted.inconclusive && fitted.failure_origin === "held-out-flat" && fitted.metric_delta === -0.75 && fitted.confidence === null,
    JSON.stringify({ passed: fitted.passed, origin: fitted.failure_origin, delta: fitted.metric_delta }),
  );
  check("the verdict reports both slices", fitted.held_out!.held_out_delta === 0 && fitted.held_out!.train_delta === -1 && fitted.held_out!.generalizes === false);
  check("the per-mode breakdown handed back leaves the held-out cases out", fitted.per_mode.candidate.all!.n === 45 && fitted.per_mode.candidate.all!.rate === 0, JSON.stringify(fitted.per_mode.candidate));
  const loosened = await verifyWith(baseline, cases(60, (i, id) => (heldSet.has(id) ? broken(i) : fine(i))), { thresholds: { min_held_out: 1_000_000 } });
  check("a verify-time threshold cannot switch the held-out gate off", !loosened.passed && loosened.failure_origin === "held-out-flat" && loosened.held_out!.min_gate_n === 10, loosened.reason);
  const real = await verifyWith(baseline, cases(60, fine));
  check("an improvement that shows on the held-out cases passes", real.passed && real.held_out!.generalizes === true && real.reason.includes("Held-out cases"), real.reason);

  panelCalls = 0;
  const noIds = await refusal(() => verifyWith(baseline, cases(60, fine).map(({ id: _id, ...row }) => row)));
  const noHeld = await refusal(() => verifyWith(baseline, cases(60, fine).filter((r) => !heldSet.has(r.id!))));
  check("a candidate without case ids is refused before grading", /every candidate row needs/.test(noIds) && panelCalls === 0, noIds);
  check("a candidate that leaves the held-out cases out is refused before grading", /missing 15 of them/.test(noHeld) && panelCalls === 0, noHeld);
  const oneHeld = held.held_out_ids[0]!;
  const fewHeld = await refusal(() => verifyWith(baseline, cases(60, fine).filter((r) => !heldSet.has(r.id!) || r.id === oneHeld)));
  check("a candidate that ships only some held-out cases is refused, so the slice cannot be shrunk below its gate", /missing 14 of them/.test(fewHeld) && panelCalls === 0, fewHeld);
  // One capture label per row would report each row's grade as that capture's "rate".
  const perRowCaptures = await refusal(() => verifyWith(baseline, cases(60, fine, (i) => ({ capture: `c-${i}` }))));
  check("every labelled capture must carry the whole held-out slice", /capture 'c-\d+' is missing/.test(perRowCaptures) && panelCalls === 0, perRowCaptures);
  const onlyHeld = await refusal(() => verifyWith(baseline, cases(60, fine).filter((r) => heldSet.has(r.id!))));
  check("a candidate of held-out cases alone is refused", /only held-out cases/.test(onlyHeld) && panelCalls === 0, onlyHeld);
  const noIdAtEstablish = await refusal(() => establish({ held_out_share: 0.25 }, rows.map(({ id: _id, ...row }) => row)));
  check("a split needs an id on every baseline row", /needs an `id` on every row/.test(noIdAtEstablish) && panelCalls === 0, noIdAtEstablish);
  const badShare = await refusal(() => establish({ held_out_share: 0.9 }, rows));
  check("a share outside the allowed range is refused", /held_out_share must be/.test(badShare), badShare);
}
{
  const small = await establish({ held_out_share: 0.25 }, cases(24, broken));
  const held = small.result.held_out!;
  check("a slice too small to gate says so", !held.gated && /too small to block a pass/.test(small.result.reason), small.result.reason);
  const heldSet = new Set(held.held_out_ids);
  const v = await verifyWith(stored(small.inserted[0]!), cases(24, (i, id) => (heldSet.has(id) ? broken(i) : fine(i))));
  check("a small held-out slice is reported and never blocks", v.passed && v.held_out!.gated === false && v.held_out!.generalizes === null && /too small to block a pass/.test(v.reason), v.reason);
}

// ── capture fingerprint ──────────────────────────────────────────────────────
{
  const { result, inserted } = await establish({ fingerprint: { capture_script: "sha-1", corpus: "sha-9" } }, cases(24, broken));
  check("the frozen fingerprint names are reported", JSON.stringify(result.fingerprint_frozen) === JSON.stringify(["capture_script", "corpus"]));
  const baseline = stored(inserted[0]!);
  const same = await verifyWith(baseline, cases(24, fine), { fingerprint: { capture_script: "sha-1", corpus: "sha-9", extra: "new" } });
  check("an unchanged rig passes and an added name is only reported", same.passed && same.capture_drift!.drifted === false && same.capture_drift!.added.join() === "extra" && same.confidence === "high", same.reason);
  const drifted = await verifyWith(baseline, cases(24, fine), { fingerprint: { capture_script: "sha-2", corpus: "sha-9" } });
  check(
    "a changed rig turns a pass into inconclusive",
    !drifted.passed && drifted.inconclusive && drifted.failure_origin === "capture-drift" && drifted.capture_drift!.changed.join() === "capture_script",
    drifted.reason,
  );
  const dropped = await verifyWith(baseline, cases(24, fine), { fingerprint: { capture_script: "sha-1" } });
  check("a frozen name that is no longer declared counts as drift", dropped.inconclusive && dropped.capture_drift!.missing.join() === "corpus");
  const silent = await verifyWith(baseline, cases(24, fine));
  check(
    "declaring no fingerprint against a frozen one is drift, not a way round it",
    !silent.passed && silent.inconclusive && silent.failure_origin === "capture-drift" && silent.capture_drift!.missing.join() === "capture_script,corpus",
    silent.reason,
  );
  const stillBroken = await verifyWith(baseline, cases(24, broken), { fingerprint: { capture_script: "sha-2", corpus: "sha-9" } });
  check("drift on a result that was not a pass is noted, not rewritten", !stillBroken.passed && stillBroken.failure_origin !== "capture-drift" && /capture drift/.test(stillBroken.reason), stillBroken.reason);
  const bad = await refusal(() => establish({ fingerprint: { rig: 7 as unknown as string } }, cases(24, broken)));
  check("a malformed fingerprint is refused", /must be a string/.test(bad), bad);
}

// ── corpus selection ─────────────────────────────────────────────────────────
{
  panelCalls = 0;
  const message = await refusal(() => establish({ corpus_selection: "failure_selected" }, cases(24, broken)));
  check("failure-selected cases without fresh re-captures are refused before grading", /at least twice/.test(message) && panelCalls === 0, message);

  // Two re-captures of the unchanged system: it fails everywhere in one run, half in the other.
  const twoRuns: OutputRow[] = [
    ...cases(20, broken, () => ({ capture: "run-1" })),
    ...cases(20, (i) => (i % 2 === 0 ? broken(i) : fine(i)), () => ({ capture: "run-2" })),
  ];
  const { result, inserted } = await establish({ corpus_selection: "failure_selected" }, twoRuns);
  const instrument = inserted[0]!.instrument!;
  check("the baseline's own run-to-run band is frozen with it", result.reproduced && instrument.capture_band === 0.5 && instrument.selection === "failure_selected", JSON.stringify(instrument));
  const baseline = stored(inserted[0]!);
  const inside = await verifyWith(baseline, cases(20, (i) => (i < 8 ? broken(i) : fine(i))));
  check(
    "a change no larger than the unchanged system's own movement is inconclusive",
    inside.inconclusive && !inside.passed && inside.significance_floor === 0.5 && inside.baseline_capture_band === 0.5 && /baseline's own capture-variance band/.test(inside.reason),
    inside.reason,
  );
  const outside = await verifyWith(baseline, cases(20, fine));
  check("a change larger than that movement passes", outside.passed && /baseline's own capture-variance band/.test(outside.reason), outside.reason);
  const unknown = await refusal(() => establish({ corpus_selection: "handpicked" as never }, cases(24, broken)));
  check("an unknown selection value is refused", /corpus_selection must be one of/.test(unknown), unknown);
}

// ── deterministic checks ─────────────────────────────────────────────────────
{
  // 10 rows are not JSON; 14 are JSON, of which the judges fail the 6 marked BROKEN.
  const rows = cases(24, (i) => (i < 10 ? `BROKEN not json ${i}` : i < 16 ? `BROKEN {"n":${i}}` : `{"n":${i}}`), () => ({ expected: "SECRET-EXPECTED" }));
  const jsonRows = rows.map((r, i) => (i >= 10 && i < 16 ? { ...r, output: `{"note":"BROKEN ${i}"}` } : r));
  panelCalls = 0;
  prompts.length = 0;
  const { result, inserted } = await establish({ hard_checks: { checks: [{ kind: "json_valid" }] } }, jsonRows);
  check("a row that fails a check is decided with no judge call", panelCalls === 14 && result.check_decided_rows === 10, `calls=${panelCalls} decided=${result.check_decided_rows}`);
  check("check failures count in the rate", result.reproduced && result.baseline_rate === Number((10 / 24).toFixed(4)), String(result.baseline_rate));
  check("an expected value never reaches a judge", !prompts.some((p) => p.includes("SECRET-EXPECTED")));
  const baseline = stored(inserted[0]!);
  check("the checks are frozen with the baseline", baseline.instrument?.checks?.checks[0]?.kind === "json_valid" && baseline.instrument.checks.decides === "fail_only");
  panelCalls = 0;
  const v = await verifyWith(baseline, cases(24, (i) => `{"n":${i}}`, () => ({ expected: "x" })));
  check("the frozen checks run on the candidate, and passing rows go to the judges", v.passed && v.check_decided_rows === 0 && panelCalls === 24, `${v.reason} calls=${panelCalls}`);
  const worse = await verifyWith(baseline, cases(24, (i) => `not json ${i}`));
  check("a candidate that fails the check everywhere is worse, with no judge call needed", !worse.passed && !worse.inconclusive && worse.check_decided_rows === 24 && worse.candidate_rate === 1, worse.reason);
}
{
  const labelled = (right: (i: number) => boolean) =>
    cases(24, (i) => JSON.stringify({ label: right(i) ? "refund" : "other" }), () => ({ expected: "Refund" }));
  const checks = { decides: "both", checks: [{ kind: "equals_expected", field: "label", case_insensitive: true }] };
  panelCalls = 0;
  const { result, inserted } = await establish({ hard_checks: checks }, labelled((i) => i >= 12));
  check("with decides both, no row reaches a judge", panelCalls === 0 && result.reproduced && result.baseline_rate === 0.5 && result.check_decided_rows === 24, `${result.reason} calls=${panelCalls}`);
  const v = await verifyWith(stored(inserted[0]!), labelled(() => true));
  check("a fully check-decided verdict is a real verdict, not a degraded panel", v.passed && !v.inconclusive && panelCalls === 0 && v.candidate_rate === 0, v.reason);
  const frozen = inserted[0]!.instrument!.expected!;
  check("the expected answers are frozen with the baseline, by case id", Object.keys(frozen).length === 24 && frozen["case-1"] === "Refund");
  const base = stored(inserted[0]!);
  // The same wrong outputs as the baseline's first half, with `expected` rewritten to agree with them.
  const ownKey = await refusal(() => verifyWith(base, cases(24, (i) => JSON.stringify({ label: i >= 12 ? "refund" : "other" }), (i) => ({ expected: i >= 12 ? "Refund" : "other" }))));
  check("a candidate cannot bring its own answer key", /differs from the one frozen/.test(ownKey) && panelCalls === 0, ownKey);
  const bare = await verifyWith(base, cases(24, () => JSON.stringify({ label: "refund" })));
  check("a candidate need not ship `expected`: the frozen value is used", bare.passed && bare.candidate_rate === 0 && panelCalls === 0, bare.reason);
  const stillWrong = await verifyWith(base, cases(24, (i) => JSON.stringify({ label: i >= 12 ? "refund" : "other" })));
  check("unchanged wrong outputs are still wrong against the frozen key", !stillWrong.passed && stillWrong.candidate_rate === 0.5, stillWrong.reason);
  const stranger = await refusal(() => verifyWith(base, [...cases(24, () => JSON.stringify({ label: "refund" })), { id: "new-case", output: "{}" }]));
  check("a case the baseline never froze cannot be decided by the check", /not a case this baseline froze/.test(stranger) && panelCalls === 0, stranger);
  const noId = await refusal(() => establish({ hard_checks: checks }, labelled(() => true).map(({ id: _id, ...row }) => row)));
  check("freezing expected answers needs case ids", /needs an `id` on every row/.test(noId), noId);
  const missing = await refusal(() => establish({ hard_checks: checks }, cases(24, () => "{}")));
  check("a check that reads `expected` refuses rows without it", /without `expected`/.test(missing) && panelCalls === 0, missing);
  const badPattern = await refusal(() => establish({ hard_checks: { checks: [{ kind: "matches", value: "(" }] } }, cases(24, broken)));
  check("an invalid pattern is refused", /not a valid regular expression/.test(badPattern), badPattern);
}

// ── cost objective ───────────────────────────────────────────────────────────
{
  const priced = (cost: number, output: (i: number) => string = fine) => cases(24, output, () => ({ cost }));
  prompts.length = 0;
  const { result, inserted } = await establish({ objective: "cost" }, priced(10.125));
  check(
    "a working system can be frozen as a cost baseline",
    result.reproduced && result.baseline_rate === 0 && result.objective === "cost" && result.baseline_cost?.mean === 10.125 && /Cost objective/.test(result.reason),
    result.reason,
  );
  check("a declared cost never reaches a judge", !prompts.some((p) => p.includes("10.125")));
  const quality = await establish({}, priced(10));
  check("the same corpus is still refused as a quality baseline", quality.result.reproduced === false && quality.result.refused_because === "not_reproduced");
  panelCalls = 0;
  const unpriced = await refusal(() => establish({ objective: "cost" }, cases(24, fine)));
  const partial = await refusal(() => establish({}, cases(24, fine, (i) => (i < 5 ? { cost: 1 } : {}))));
  const negative = await refusal(() => establish({}, cases(24, fine, () => ({ cost: -1 }))));
  check("a cost objective without declared costs is refused before grading", /carries no row.cost/.test(unpriced) && panelCalls === 0, unpriced);
  check("a partially priced corpus is refused before grading", /PARTIALLY priced/.test(partial) && panelCalls === 0, partial);
  check("a negative cost is refused", /non-negative/.test(negative), negative);
  const free = await refusal(() => establish({ objective: "cost" }, priced(0)));
  check("a cost baseline with nothing to save is refused before grading", /nothing to save/.test(free) && panelCalls === 0, free);

  const baseline = stored(inserted[0]!);
  const saved = await verifyWith(baseline, priced(6));
  check("a saving with quality held passes", saved.passed && saved.objective === "cost" && saved.cost!.cheaper && Math.abs(saved.cost!.change + 0.4074) < 0.001, saved.reason);
  const tiny = await verifyWith(baseline, priced(10));
  check(
    "a saving too small to establish is inconclusive and is not filed as noise or low-N",
    tiny.inconclusive && !tiny.passed && tiny.failure_origin === null && !/noise floor/i.test(tiny.reason) && !/Effective-N/i.test(tiny.reason),
    tiny.reason,
  );
  const cheapButWorse = await verifyWith(baseline, priced(6, (i) => (i < 8 ? broken(i) : fine(i))));
  check("a saving that costs quality does not pass", !cheapButWorse.passed && !cheapButWorse.inconclusive && /Quality did NOT hold/.test(cheapButWorse.reason), cheapButWorse.reason);
  const dearer = await verifyWith(baseline, priced(13));
  check("a dearer candidate does not pass", !dearer.passed && !dearer.inconclusive && dearer.cost!.dearer, dearer.reason);
  const noisy = await verifyWith(baseline, cases(24, fine, (i) => ({ cost: i < 12 ? 6 : 12, capture: i < 12 ? "run-1" : "run-2" })));
  check("a saving inside the cost's own run-to-run spread is not established", noisy.inconclusive && noisy.cost!.band > 0.5, JSON.stringify(noisy.cost));
  const noCost = await refusal(() => verifyWith(baseline, cases(24, fine)));
  check("a candidate without costs is refused on a cost baseline", /carries no row.cost/.test(noCost), noCost);
}
{
  // Cost reported on a quality baseline: informational, never part of the verdict.
  const { inserted } = await establish({}, cases(24, broken, () => ({ cost: 10 })));
  const v = await verifyWith(stored(inserted[0]!), cases(24, fine, () => ({ cost: 20 })));
  check("on a quality baseline the cost change is reported and does not gate", v.passed && v.objective === "quality" && v.cost!.dearer, v.reason);
}

// ── an instrument that cannot be read ────────────────────────────────────────
{
  const { inserted } = await establish({ held_out_share: 0.25 }, cases(60, broken));
  const damaged = stored({ ...inserted[0]!, instrument: { split: { share: 0.25 } } as never });
  check("a damaged stored instrument is reported as unreadable", damaged.instrument === null && !!damaged.instrument_unreadable);
  panelCalls = 0;
  const message = await refusal(() => verifyWith(damaged, cases(60, fine)));
  check("verify refuses an unreadable instrument before grading", /instrument is unreadable/.test(message) && panelCalls === 0, message);
  check("a double-encoded instrument still reads", parseStoredInstrument(JSON.stringify(inserted[0]!.instrument)).instrument?.split?.held_out_ids.length === 15);
}

console.log(failures ? `\n${failures} of ${total} FAILED` : `\nALL PASS  (${total} checks)`);
process.exit(failures ? 1 : 0);
