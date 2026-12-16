// Titration MCP — deterministic checks ahead of the judge panel (PURE, import-free,
// offline-tested).
//
// THE GAP THIS CLOSES: every row went to the judge panel, including rows a program can
// decide. Whether an output is valid JSON, carries a required field, or equals an expected
// label is not a matter of opinion. Asking three models costs money, takes minutes, and
// adds judge noise to a question that has none.
//
// A check set is declared when the baseline is established and frozen with it, exactly
// like the rubric: the same checks then run on every later candidate. A row that fails a
// check is a failure, decided here with no judge call. With `decides: "both"` a row that
// satisfies every check is a pass and never reaches a judge either; with `"fail_only"`
// (the default) it goes on to the panel, which grades what a check cannot see.
//
// The engine never runs the Player's code. A check reads only what the row shipped: its
// `output`, its harness-written `record` (where a test run's result belongs), and its
// `expected` value. `expected` is used here and nowhere else — it is never shown to a judge.

export const HARD_CHECK_KINDS = [
  "json_valid", // the text parses as JSON
  "contains", // the text contains `value`
  "not_contains", // the text does not contain `value`
  "matches", // the text matches the regular expression `value`
  "not_matches", // the text does not match it
  "equals_expected", // the text (or its JSON `field`) equals the row's `expected`
] as const;
export type HardCheckKind = (typeof HARD_CHECK_KINDS)[number];
export type HardCheckTarget = "output" | "record";
export type HardCheckDecides = "fail_only" | "both";

export interface HardCheck {
  kind: HardCheckKind;
  target: HardCheckTarget;
  value?: string;
  field?: string; // equals_expected: dotted path into the text parsed as JSON
  case_insensitive?: boolean;
}

export interface HardCheckSet {
  decides: HardCheckDecides;
  checks: HardCheck[];
}

export interface CheckableRow {
  output: string;
  record?: string | null;
  expected?: string | null;
}

// `text`: a pattern is tried against at most this much of the row. This bounds the cost of
// an ordinary pattern on a very long output; it does not make a pathological pattern safe.
export const HARD_CHECK_LIMITS = { checks: 8, value: 2_000, pattern: 500, field: 200, text: 200_000 } as const;

const NEEDS_VALUE: readonly HardCheckKind[] = ["contains", "not_contains", "matches", "not_matches"];
const IS_PATTERN: readonly HardCheckKind[] = ["matches", "not_matches"];

function parseOne(raw: unknown, index: number): HardCheck {
  const at = `hard_checks.checks[${index}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${at} must be an object`);
  const c = raw as Record<string, unknown>;
  if (typeof c.kind !== "string" || !(HARD_CHECK_KINDS as readonly string[]).includes(c.kind)) {
    throw new Error(`${at}.kind must be one of ${HARD_CHECK_KINDS.join(" | ")}`);
  }
  const kind = c.kind as HardCheckKind;
  if (c.target !== undefined && c.target !== "output" && c.target !== "record") {
    throw new Error(`${at}.target must be 'output' or 'record'`);
  }
  const check: HardCheck = { kind, target: c.target === "record" ? "record" : "output" };
  if (NEEDS_VALUE.includes(kind)) {
    const limit = IS_PATTERN.includes(kind) ? HARD_CHECK_LIMITS.pattern : HARD_CHECK_LIMITS.value;
    if (typeof c.value !== "string" || c.value.length === 0 || c.value.length > limit) {
      throw new Error(`${at}.value must be a string of 1 to ${limit} characters for kind '${kind}'`);
    }
    if (IS_PATTERN.includes(kind)) {
      try {
        new RegExp(c.value);
      } catch (error) {
        throw new Error(`${at}.value is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    check.value = c.value;
  } else if (c.value !== undefined) {
    throw new Error(`${at}.value is not used by kind '${kind}'`);
  }
  if (c.field !== undefined) {
    if (kind !== "equals_expected") throw new Error(`${at}.field is only used by kind 'equals_expected'`);
    if (typeof c.field !== "string" || !c.field.trim() || c.field.length > HARD_CHECK_LIMITS.field) {
      throw new Error(`${at}.field must be a dotted path of 1 to ${HARD_CHECK_LIMITS.field} characters`);
    }
    check.field = c.field.trim();
  }
  if (c.case_insensitive !== undefined) {
    if (typeof c.case_insensitive !== "boolean") throw new Error(`${at}.case_insensitive must be a boolean`);
    if (kind === "json_valid") throw new Error(`${at}.case_insensitive is not used by kind 'json_valid'`);
    if (c.case_insensitive) check.case_insensitive = true;
  }
  return check;
}

/** Returns undefined when absent; throws when present and malformed. Used on input and on a stored baseline. */
export function parseHardChecks(value: unknown): HardCheckSet | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("hard_checks must be an object { decides?, checks }");
  const v = value as Record<string, unknown>;
  if (v.decides !== undefined && v.decides !== "fail_only" && v.decides !== "both") {
    throw new Error("hard_checks.decides must be 'fail_only' or 'both'");
  }
  if (!Array.isArray(v.checks) || v.checks.length === 0) throw new Error("hard_checks.checks must be a non-empty array");
  if (v.checks.length > HARD_CHECK_LIMITS.checks) {
    throw new Error(`hard_checks.checks has ${v.checks.length} entries; maximum is ${HARD_CHECK_LIMITS.checks}`);
  }
  return { decides: v.decides === "both" ? "both" : "fail_only", checks: v.checks.map(parseOne) };
}

// A check that reads a field every row must carry is refused upfront when a row lacks it:
// "no expected value" is a hole in the corpus, never a failed output.
export function rowsUnfitForChecks(set: HardCheckSet | undefined, rows: CheckableRow[]): { field: "expected" | "record"; indices: number[] } | null {
  if (!set) return null;
  const needs: ("expected" | "record")[] = [];
  if (set.checks.some((c) => c.kind === "equals_expected")) needs.push("expected");
  if (set.checks.some((c) => c.target === "record")) needs.push("record");
  for (const field of needs) {
    const indices: number[] = [];
    (rows ?? []).forEach((row, index) => {
      if (typeof row?.[field] !== "string" && indices.length < 20) indices.push(index);
    });
    if (indices.length > 0) return { field, indices };
  }
  return null;
}

const squash = (text: string, fold: boolean): string => {
  const t = text.trim().replace(/\s+/g, " ");
  return fold ? t.toLowerCase() : t;
};

function readPath(text: string, path: string): string | null {
  let node: unknown;
  try {
    node = JSON.parse(text);
  } catch {
    return null;
  }
  for (const key of path.split(".")) {
    if (node === null || typeof node !== "object") return null;
    node = (node as Record<string, unknown>)[key];
  }
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);
  return null; // absent, null, or a nested value: nothing to compare
}

/** Does this row satisfy this one check? */
export function checkHolds(check: HardCheck, row: CheckableRow): boolean {
  const text = String((check.target === "record" ? row.record : row.output) ?? "");
  const fold = check.case_insensitive === true;
  switch (check.kind) {
    case "json_valid":
      try {
        JSON.parse(text.trim());
        return true;
      } catch {
        return false;
      }
    case "contains":
    case "not_contains": {
      const found = fold ? text.toLowerCase().includes(check.value!.toLowerCase()) : text.includes(check.value!);
      return check.kind === "contains" ? found : !found;
    }
    case "matches":
    case "not_matches": {
      const found = new RegExp(check.value!, fold ? "i" : "").test(text.slice(0, HARD_CHECK_LIMITS.text));
      return check.kind === "matches" ? found : !found;
    }
    case "equals_expected": {
      const actual = check.field ? readPath(text, check.field) : text;
      return actual !== null && squash(actual, fold) === squash(String(row.expected ?? ""), fold);
    }
  }
}

export const usesExpected = (set: HardCheckSet | undefined): boolean =>
  !!set && set.checks.some((c) => c.kind === "equals_expected");

// The expected value of each case is part of the instrument. If a later capture could bring
// its own, the party being graded would be writing the answer key: ship `expected` equal to
// the output and every row passes. So the values are taken ONCE, from the baseline rows,
// keyed by case id, and every later row is checked against those.
export function freezeExpected(rows: { id?: string | null; expected?: string | null }[]): Record<string, string> {
  const frozen: Record<string, string> = {};
  (rows ?? []).forEach((row, index) => {
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    if (!id) throw new Error(`a check that reads \`expected\` needs an \`id\` on every row (missing at index ${index}): the expected values are frozen by case id`);
    const expected = String(row.expected ?? "");
    if (id in frozen && frozen[id] !== expected) {
      throw new Error(`case '${id}' appears with two different \`expected\` values; one case has one expected answer`);
    }
    frozen[id] = expected;
  });
  return frozen;
}

/** Rows with the frozen expected value put in place of whatever they shipped. Throws on a case the baseline never froze, or on a shipped value that disagrees. */
export function applyFrozenExpected<T extends { id?: string | null; expected?: string | null }>(
  rows: T[],
  frozen: Record<string, string>,
): T[] {
  return (rows ?? []).map((row, index) => {
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    if (!id || !(id in frozen)) {
      throw new Error(
        `row ${index} ${id ? `has id '${id}', which` : "has no id, and so"} is not a case this baseline froze an expected value for. ` +
        `A check that reads \`expected\` can only decide the cases the baseline was established on.`,
      );
    }
    if (typeof row.expected === "string" && row.expected !== frozen[id]) {
      throw new Error(
        `row ${index} (case '${id}') ships an \`expected\` value that differs from the one frozen with the baseline. ` +
        `The expected answers are part of the baseline; to change one, establish a new baseline.`,
      );
    }
    return { ...row, expected: frozen[id] };
  });
}

/** "fail" / "pass" when the checks decide the row; null when it goes on to the judge panel. */
export function decideByChecks(set: HardCheckSet | undefined, row: CheckableRow): "pass" | "fail" | null {
  if (!set) return null;
  for (const check of set.checks) {
    if (!checkHolds(check, row)) return "fail";
  }
  return set.decides === "both" ? "pass" : null;
}
