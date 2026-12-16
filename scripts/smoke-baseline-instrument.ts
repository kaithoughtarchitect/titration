// Titration MCP — live DB smoke test for baselines.instrument (db/003). NOT part of the
// offline unit suite — this needs a real Postgres with `npm run setup` applied, and makes
// no model call.
//
// Proves, against the real store functions:
//   (a) a baseline that freezes instrument extras writes them as a jsonb OBJECT (not a
//       double-encoded string) and reads them back unchanged;
//   (b) the same holds when row grades are retained beside it;
//   (c) a baseline that freezes none stores NULL and loads with no instrument;
//   (d) a stored value that is not a readable instrument loads as unreadable, never as
//       "no instrument";
//   (e) cleanup deletes every row this smoke created.
//
// Run: TITRATION_DATABASE_URL=postgres://... npx tsx scripts/smoke-baseline-instrument.ts

import "../server/bootstrap-env";

import postgres from "postgres";
import { postgresOptions } from "../lib/db-connect-core";
import { close as closeStorePool } from "../lib/store";
import { hasInstrumentColumn, insertBaseline, loadBaseline, loadBaselineDetail, type NewBaseline } from "../lib/baseline";
import { buildInstrument } from "../lib/baseline-instrument-core";
import { parseHardChecks } from "../lib/hard-check-core";

const SMOKE_PROJECT = "smoke-baseline-instrument";

let failures = 0;
function check(name: string, condition: boolean, detail = ""): void {
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : `  — ${detail}`}`);
  if (!condition) failures++;
}

// jsonb does not keep key order, so compare with the keys sorted.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

async function main(): Promise<void> {
  const databaseUrl = process.env.TITRATION_DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("Set TITRATION_DATABASE_URL before running scripts/smoke-baseline-instrument.ts.");
    process.exit(1);
  }
  delete process.env.OPENROUTER_API_KEY; // nothing here may call a model

  const verify = postgres(databaseUrl, postgresOptions(databaseUrl, process.env));
  async function deleteSmokeProject(): Promise<void> {
    const [t] = await verify`select id from tenants where slug = ${SMOKE_PROJECT}`;
    if (!t) return;
    await verify`delete from baselines where tenant_id = ${t.id}`;
    await verify`delete from tenants where id = ${t.id}`;
  }

  const base: NewBaseline = {
    goal: "smoke: instrument round trip",
    rubric_text: "Fail when the reply is marked as a failure.",
    rubric_hash: "smoke-rubric-hash",
    baseline_rate: 0.5,
    effective_n: 24,
    agreement: 1,
    per_mode: { all: { rate: 0.5, n: 24 } },
    per_judge: { "judge-a": { rate: 0.5, n: 24 }, "judge-b": { rate: 0.5, n: 24 } },
    reproduced: true,
  };
  const instrument = buildInstrument({
    objective: "cost",
    fingerprint: { capture_script: "sha-1", corpus: "sha-2" },
    selection: "failure_selected",
    capture_band: 0.125,
    split: {
      share: 0.25,
      seed: "smoke-rubric-hash",
      held_out_ids: ["case-3", "case-7"],
      cases: 8,
      min_gate_n: 10,
      rates: { train: { rate: 0.5, n: 18 }, held_out: { rate: 0.5, n: 6 } },
    },
    checks: parseHardChecks({ decides: "both", checks: [{ kind: "equals_expected", field: "label", case_insensitive: true }, { kind: "not_matches", value: "\\berror\\b", target: "record" }] }),
    expected: { "case-1": "refund", "case-3": "other" },
    cost: { mean: 10.5, n: 24, band: 0.02 },
  })!;

  try {
    await deleteSmokeProject();
    check("the instrument column exists (db/003 applied)", await hasInstrumentColumn());

    // (a)
    const { baseline_id: withInstrument } = await insertBaseline(SMOKE_PROJECT, { ...base, instrument });
    const [raw] = await verify`select jsonb_typeof(instrument) as kind from baselines where id = ${withInstrument}`;
    check("the instrument is stored as a jsonb object", raw?.kind === "object", String(raw?.kind));
    const loaded = await loadBaseline(SMOKE_PROJECT, withInstrument);
    check("the instrument reads back unchanged", !loaded.instrument_unreadable && canonical(loaded.instrument) === canonical(instrument), canonical(loaded.instrument));

    // (b)
    const per_row = [{ id: "case-1", mode: "all", verdict: "fail" as const, inconclusive: false, agreement: 1, byJudge: { "judge-a": "fail" }, panelFailed: [] }];
    const { baseline_id: withBoth } = await insertBaseline(SMOKE_PROJECT, { ...base, instrument, per_row });
    const detail = await loadBaselineDetail(SMOKE_PROJECT, withBoth);
    check("retained rows and the instrument are stored together", detail.per_row?.length === 1 && detail.instrument?.split?.held_out_ids.length === 2, JSON.stringify({ rows: detail.per_row?.length, split: detail.instrument?.split }));
    const { baseline_id: instrumentOnly } = await insertBaseline(SMOKE_PROJECT, { ...base, instrument: { capture_band: 0.3 } });
    const [rowsKind] = await verify`select per_row is null as no_rows from baselines where id = ${instrumentOnly}`;
    check("an instrument without retained rows leaves per_row NULL", rowsKind?.no_rows === true);

    // (c)
    const { baseline_id: plain } = await insertBaseline(SMOKE_PROJECT, base);
    const [plainRaw] = await verify`select instrument is null as empty from baselines where id = ${plain}`;
    const plainLoaded = await loadBaseline(SMOKE_PROJECT, plain);
    check("a baseline that freezes nothing stores NULL", plainRaw?.empty === true && plainLoaded.instrument === null && !plainLoaded.instrument_unreadable);

    // (d)
    await verify`update baselines set instrument = ${verify.json({ checks: { checks: [{ kind: "not-a-kind" }] } })} where id = ${plain}`;
    const damaged = await loadBaseline(SMOKE_PROJECT, plain);
    check("a stored value that is not a readable instrument loads as unreadable", damaged.instrument === null && !!damaged.instrument_unreadable, String(damaged.instrument_unreadable));
  } finally {
    // (e)
    await deleteSmokeProject();
    const [left] = await verify`select id from tenants where slug = ${SMOKE_PROJECT}`;
    check("cleanup removed the smoke project", left === undefined);
    await verify.end();
    await closeStorePool();
  }

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
