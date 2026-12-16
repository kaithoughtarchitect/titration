// Titration MCP — how the corpus was chosen (PURE, import-free, offline-tested).
//
// THE GAP THIS CLOSES: cases are usually collected because they went wrong. A system that
// varies from run to run fails a given case some of the time, so a set picked from the
// runs that failed overstates how often it fails: run the same unchanged system on those
// cases again and the rate drops with no fix at all. Freeze the outputs that got the cases
// picked as the baseline, and that drop is credited to whatever change comes next.
//
// The engine cannot see how a corpus was assembled, so the Player says. A corpus declared
// `failure_selected` must ship fresh re-captures of the unchanged system, labelled as
// replicates, so the frozen rate is one the cases produce again and not the one that
// selected them. The baseline's own run-to-run band is then kept with the baseline, and
// every later improvement has to clear it.

export const CORPUS_SELECTIONS = ["failure_selected", "representative"] as const;
export type CorpusSelection = (typeof CORPUS_SELECTIONS)[number];

/** A single-capture corpus failing at or above this rate looks hand-picked for failing. */
export const SELECTED_LOOKING_RATE = 0.9;

export function parseCorpusSelection(value: unknown): CorpusSelection | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(CORPUS_SELECTIONS as readonly string[]).includes(value)) {
    throw new Error(`corpus_selection must be one of ${CORPUS_SELECTIONS.join(" | ")}`);
  }
  return value as CorpusSelection;
}

export function distinctCaptureLabels(rows: { capture?: string | null }[]): number {
  const labels = new Set<string>();
  for (const row of rows ?? []) {
    if (typeof row?.capture === "string" && row.capture.trim()) labels.add(row.capture.trim());
  }
  return labels.size;
}

/** The refusal text when a failure-selected corpus ships without fresh replicates, else null. */
export function selectionRefusal(selection: CorpusSelection | undefined, captureLabels: number): string | null {
  if (selection !== "failure_selected" || captureLabels >= 2) return null;
  return (
    "corpus_selection is 'failure_selected' but baseline_outputs carries " +
    `${captureLabels === 0 ? "no capture labels" : "one capture label"}. Cases picked because they failed fail less often ` +
    "when the same unchanged system runs them again, so the outputs that got them picked overstate the failure rate. " +
    "Capture the unchanged system on these cases again, at least twice, and label every row with its capture " +
    "(row.capture). Refused before grading, so no judge spend was used."
  );
}

/** A note for the establish reason when an undeclared, single-capture corpus fails almost everywhere. */
export function selectionWarning(input: {
  selection: CorpusSelection | undefined;
  captureLabels: number;
  rate: number;
}): string {
  if (input.selection !== undefined || input.captureLabels >= 2 || input.rate < SELECTED_LOOKING_RATE) return "";
  return (
    ` ⚠ ${(input.rate * 100).toFixed(1)}% of this corpus fails on a single capture. If these cases were picked because ` +
    "they failed, the rate is higher than a fresh run would give and the next change will be credited with the difference: " +
    "re-capture the unchanged system at least twice, label the rows (row.capture) and declare corpus_selection."
  );
}
