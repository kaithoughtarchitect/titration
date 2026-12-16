// Titration MCP — corpus_audit I/O.
//
// Reads the cases of a corpus one small batch at a time with a SINGLE helper model and
// returns named flags per case, next to exact corpus statistics that need no model. The
// flags, the prompt, the reply parsing and the report assembly are pure and live in
// corpus-audit-core.ts; this file only makes the calls.
//
// Like harness_validate, this is a single-model advisory read, not a verdict: nothing is
// graded, so the two-vendor-family rule for numeric verdicts does not apply. STATELESS: no
// project, no card read, no database write.

import { callJudge, HELPER_TIMEOUT_MS, type JudgeSpec } from "./judge";
import { familyForOpenRouterSlug } from "./referee-catalog-core";
import { resolveHelperJudgeSpec } from "./judges-roster";
import {
  AUDIT_MAX_CASES, AUDIT_SYSTEM, assembleAudit, buildAuditPrompt, corpusStats, parseAuditReply, toBatches,
  type AuditCase, type CaseFinding, type CorpusAuditReport,
} from "./corpus-audit-core";

const CONCURRENCY = 3;

export interface CorpusAuditInput {
  goal: string;
  rubric: string;
  cases: unknown;
  audit_model?: string; // override the single helper model (an OpenRouter slug)
}

export type AuditCallPort = (spec: JudgeSpec, system: string, user: string) => Promise<unknown>;

function normalizeCases(value: unknown): AuditCase[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("cases[] is required (the corpus cases to read)");
  return value.map((raw, index) => {
    const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      id: text(c.id)?.trim() || `case-${index + 1}`,
      ...(text(c.mode) ? { mode: text(c.mode) } : {}),
      ...(text(c.input) !== undefined ? { input: text(c.input) } : {}),
      ...(text(c.expected) !== undefined ? { expected: text(c.expected) } : {}),
      ...(text(c.output) !== undefined ? { output: text(c.output) } : {}),
    };
  });
}

export async function corpusAuditWith(
  call: AuditCallPort,
  resolveSpec: () => Promise<JudgeSpec>,
  input: CorpusAuditInput,
): Promise<CorpusAuditReport> {
  const goal = String(input?.goal ?? "").trim();
  const rubric = String(input?.rubric ?? "").trim();
  if (!goal) throw new Error("goal is required (the failure the corpus is meant to measure)");
  if (!rubric) throw new Error("rubric is required (the pass/fail criterion the cases will be graded under)");
  const cases = normalizeCases(input.cases);
  const stats = corpusStats(cases);

  // A case with no input cannot be read, and a repeated id cannot be told apart in a reply.
  const seen = new Set<string>();
  const readable: AuditCase[] = [];
  const unread: { id: string; why: string }[] = [];
  for (const c of cases) {
    if (!(c.input ?? "").trim()) unread.push({ id: c.id, why: "no input text" });
    else if (seen.has(c.id)) unread.push({ id: c.id, why: "id already used by an earlier case" });
    else {
      seen.add(c.id);
      readable.push(c);
    }
  }
  for (const c of readable.slice(AUDIT_MAX_CASES)) {
    unread.push({ id: c.id, why: `over the ${AUDIT_MAX_CASES}-case limit of one call; audit the rest in a second call` });
  }
  const batches = toBatches(readable.slice(0, AUDIT_MAX_CASES));
  if (batches.length === 0) return assembleAudit(stats, [], unread);

  const spec = await resolveSpec();
  const findings: CaseFinding[] = [];
  const errors: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      const ids = batch.map((c) => c.id);
      try {
        const parsed = parseAuditReply(await call(spec, AUDIT_SYSTEM, buildAuditPrompt(goal, rubric, batch)), ids);
        findings.push(...parsed.findings);
        for (const id of parsed.missing) unread.push({ id, why: "the reviewing model's reply left this case out" });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
        for (const id of ids) unread.push({ id, why: `the reviewing call failed: ${message.slice(0, 200)}` });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));

  // Every batch failing is not a clean audit with a long unread list — it is no audit.
  if (errors.length === batches.length) {
    throw new Error(`corpus_audit could not read any case: ${errors[0]}`);
  }
  const order = new Map(readable.map((c, i) => [c.id, i]));
  findings.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return assembleAudit(stats, findings, unread);
}

export async function corpusAudit(input: CorpusAuditInput): Promise<CorpusAuditReport> {
  return corpusAuditWith(
    (spec, system, user) => callJudge(spec, system, user, { timeoutMs: HELPER_TIMEOUT_MS }),
    async () =>
      input.audit_model
        ? { id: "audit", family: familyForOpenRouterSlug(input.audit_model), door: "openrouter", model: input.audit_model }
        : resolveHelperJudgeSpec(),
    input,
  );
}
