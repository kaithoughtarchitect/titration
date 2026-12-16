// Titration MCP — corpus_audit (no network, no DB, no model, $0).
//
// The pure layer is tested directly. The I/O layer runs against an IDEAL-MODEL fake
// transport: it returns whatever reply the test scripts, so it proves batching, reply
// handling and failure accounting — never what a real model would flag.
// Run: npx tsx lib/__tests__/corpus-audit.test.ts

import {
  AUDIT_BATCH, AUDIT_FLAGS, AUDIT_MAX_CASES, AUDIT_SYSTEM, assembleAudit, buildAuditPrompt, corpusStats, parseAuditReply, toBatches,
  type AuditCase,
} from "../corpus-audit-core";
import type { JudgeSpec } from "../judge";

process.env.TITRATION_DATABASE_URL ??= "postgres://127.0.0.1:1/titration-offline-import-only";
const { corpusAuditWith } = await import("../corpus-audit");

let failures = 0;
let total = 0;
function check(name: string, cond: boolean, detail = "") {
  total++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  — ${detail}`}`);
  if (!cond) failures++;
}

// ── exact statistics ─────────────────────────────────────────────────────────
{
  const cases: AuditCase[] = [
    { id: "a", mode: "billing", input: "Where is my refund?" },
    { id: "b", mode: "billing", input: "Where is my refund?" },
    { id: "c", mode: "billing", input: "where is MY refund" },
    { id: "d", mode: "billing", input: "I was charged twice last month." },
    { id: "e", mode: "billing", input: "Cancel my plan please." },
    { id: "f", mode: "billing", input: "Update the card on file." },
    { id: "g", mode: "tech", input: "x".repeat(900) },
    { id: "h", mode: "tech", input: "   " },
    { id: "a", mode: "tech", input: "The app will not open today." },
  ];
  const stats = corpusStats(cases);
  check("repeated ids are reported", stats.duplicate_ids.join() === "a");
  check("blank inputs are reported", stats.blank_inputs.join() === "h");
  check("exact duplicates are grouped", stats.exact_duplicates.length === 1 && stats.exact_duplicates[0]!.join() === "a,b");
  check("near duplicates are a separate, wider group", stats.near_duplicates.length === 1 && stats.near_duplicates[0]!.join() === "a,b,c", JSON.stringify(stats.near_duplicates));
  check("modes are counted and thin ones named", stats.modes.billing === 6 && stats.modes.tech === 3 && stats.thin_modes.join() === "tech");
  check("a far longer input is an outlier", stats.length_outliers.join() === "g", stats.length_outliers.join());
  check("each finding has a plain warning", stats.warnings.length === 6, String(stats.warnings.length));
  const clean = corpusStats(Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, input: `a distinct question number ${i} about topic ${i * 7}` })));
  check("a clean corpus raises no warning, and one mode is never thin", clean.warnings.length === 0 && clean.thin_modes.length === 0, clean.warnings.join(" | "));
}

// ── prompt and reply handling ────────────────────────────────────────────────
{
  const prompt = buildAuditPrompt("no invented refunds", "Fail when a refund is promised.", [
    { id: "k1", mode: "billing", input: "Refund?", expected: "no", output: "Sure, refunded." },
    { id: "k2", input: "Hello" },
  ]);
  check("the prompt carries goal, rubric, and each case's fields", prompt.includes("GOAL:\nno invented refunds") && prompt.includes("RUBRIC:\nFail when a refund is promised.") && prompt.includes('<case id="k1" bucket="billing">') && prompt.includes("EXPECTED ANSWER:\nno") && prompt.includes("SAMPLE OUTPUT:\nSure, refunded."));
  check("absent fields are not invented", !prompt.split('<case id="k2">')[1]!.includes("EXPECTED ANSWER"));
  check("the system prompt lists every flag", Object.keys(AUDIT_FLAGS).every((flag) => AUDIT_SYSTEM.includes(`- ${flag}:`)));
  check("batches hold the documented size", toBatches(Array.from({ length: 14 }, (_, i) => i)).map((b) => b.length).join() === `${AUDIT_BATCH},${AUDIT_BATCH},2`);

  const parsed = parseAuditReply(
    {
      cases: [
        { id: "k1", overall: "ok", flags: [{ flag: "ambiguous", why: "'Refund?' could ask for status or request one." }, { flag: "made_up", why: "x" }, { flag: "shortcut", why: "  " }, { flag: "ambiguous", why: "again" }] },
        { id: "k2", overall: "broken", flags: [] },
        { id: "never-asked", overall: "broken", flags: [{ flag: "shortcut", why: "y" }] },
        { id: "k1", overall: "broken", flags: [] },
        "noise",
      ],
    },
    ["k1", "k2", "k3"],
  );
  const k1 = parsed.findings.find((f) => f.id === "k1")!;
  check("unknown, blank and repeated flags are dropped", k1.flags.length === 1 && k1.flags[0]!.flag === "ambiguous");
  check("a flagged case is never ok", k1.overall === "review");
  check("a case with no flag is ok whatever the model said", parsed.findings.find((f) => f.id === "k2")!.overall === "ok");
  check("ids that were not asked about are ignored, and the first entry for an id wins", parsed.findings.length === 2);
  check("a case the reply left out is missing, not clean", parsed.missing.join() === "k3");
  check("a reply of the wrong shape yields no findings", parseAuditReply("nonsense", ["k1"]).missing.join() === "k1" && parseAuditReply({ cases: "x" }, ["k1"]).findings.length === 0);

  const report = assembleAudit(corpusStats([{ id: "k1", input: "a" }]), [
    { id: "k2", overall: "ok", flags: [] },
    { id: "k1", overall: "review", flags: [{ flag: "ambiguous", why: "w" }] },
    { id: "k4", overall: "broken", flags: [{ flag: "cannot_fail", why: "w" }, { flag: "ambiguous", why: "w" }] },
  ], [{ id: "k3", why: "left out" }]);
  check("the report counts by overall and by flag", report.summary.ok === 1 && report.summary.review === 1 && report.summary.broken === 1 && report.summary.by_flag.ambiguous === 2 && report.summary.by_flag.cannot_fail === 1);
  check("only flagged cases are listed, broken first", report.findings.map((f) => f.id).join() === "k4,k1");
  check("the report is marked advisory and names unread cases", report.advisory === true && report.reviewed === 3 && report.unread.length === 1 && /not read/.test(report.note));
}

// ── the calls ────────────────────────────────────────────────────────────────
const spec: JudgeSpec = { id: "audit", family: "openai", door: "openrouter", model: "ideal-model" };
const idsIn = (user: string) => [...user.matchAll(/<case id="([^"]+)"/g)].map((m) => m[1]!);
{
  const cases = Array.from({ length: 14 }, (_, i) => ({ id: `q${i + 1}`, input: `a distinct question number ${i + 1}`, mode: "all" }));
  const seen: string[][] = [];
  const report = await corpusAuditWith(
    async (_spec, system, user) => {
      const ids = idsIn(user);
      seen.push(ids);
      if (system !== AUDIT_SYSTEM) throw new Error("wrong system prompt");
      return { cases: ids.map((id) => ({ id, overall: id === "q3" ? "broken" : "ok", flags: id === "q3" ? [{ flag: "cannot_fail", why: "nothing to refuse here" }] : [] })) };
    },
    async () => spec,
    { goal: "g", rubric: "r", cases },
  );
  check("every case is read once, in batches", seen.length === 3 && seen.flat().sort().join() === cases.map((c) => c.id).sort().join());
  check("the flagged case comes back with its reason", report.reviewed === 14 && report.findings.length === 1 && report.findings[0]!.id === "q3" && report.unread.length === 0);
}
{
  const cases = Array.from({ length: 12 }, (_, i) => ({ id: `q${i + 1}`, input: `a distinct question number ${i + 1}` }));
  const report = await corpusAuditWith(
    async (_spec, _system, user) => {
      const ids = idsIn(user);
      if (ids.includes("q7")) throw new Error("provider unavailable");
      return { cases: ids.filter((id) => id !== "q2").map((id) => ({ id, overall: "ok", flags: [] })) };
    },
    async () => spec,
    { goal: "g", rubric: "r", cases },
  );
  check("a failed batch and a skipped case are unread, not clean", report.reviewed === 5 && report.unread.length === 7 && report.unread.some((u) => u.id === "q2" && /left this case out/.test(u.why)) && report.unread.filter((u) => /provider unavailable/.test(u.why)).length === 6, JSON.stringify(report.unread));
  let message = "";
  try {
    await corpusAuditWith(async () => { throw new Error("provider unavailable"); }, async () => spec, { goal: "g", rubric: "r", cases });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  check("every batch failing is an error, not an empty audit", /could not read any case/.test(message), message);
}
{
  let calls = 0;
  const many = Array.from({ length: AUDIT_MAX_CASES + 5 }, (_, i) => ({ id: `q${i + 1}`, input: `a distinct question number ${i + 1}` }));
  const report = await corpusAuditWith(
    async (_spec, _system, user) => {
      calls++;
      return { cases: idsIn(user).map((id) => ({ id, overall: "ok", flags: [] })) };
    },
    async () => spec,
    { goal: "g", rubric: "r", cases: [...many, { id: "blank", input: " " }, { id: "q1", input: "a repeated id" }, { input: "no id given" }] },
  );
  check("cases over the limit, blank cases and repeated ids are listed as unread", calls === AUDIT_MAX_CASES / AUDIT_BATCH && report.reviewed === AUDIT_MAX_CASES && report.unread.length === 8 && report.stats.cases === AUDIT_MAX_CASES + 8, `calls=${calls} reviewed=${report.reviewed} unread=${report.unread.length}`);
  check("a case without an id gets a positional one", report.unread.some((u) => u.id === `case-${AUDIT_MAX_CASES + 8}`), JSON.stringify(report.unread.map((u) => u.id)));
  let resolved = 0;
  const blankOnly = await corpusAuditWith(async () => ({}), async () => { resolved++; return spec; }, { goal: "g", rubric: "r", cases: [{ id: "b", input: "" }] });
  check("nothing readable means no model is resolved or called", resolved === 0 && blankOnly.reviewed === 0 && blankOnly.unread.length === 1);
  const refuse = async (input: Record<string, unknown>) => {
    try {
      await corpusAuditWith(async () => ({}), async () => spec, input as never);
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  check("goal, rubric and cases are required", /goal is required/.test(await refuse({ rubric: "r", cases: many })) && /rubric is required/.test(await refuse({ goal: "g", cases: many })) && /cases\[\] is required/.test(await refuse({ goal: "g", rubric: "r", cases: [] })));
}

console.log(failures ? `\n${failures} of ${total} FAILED` : `\nALL PASS  (${total} checks)`);
process.exit(failures ? 1 : 0);
