// Titration MCP — judge reply acceptance (no network, no DB, no model — $0).
// The acceptance rule is proven against the RECORDED real OpenRouter replies under
// fixtures/openrouter/recorded: every one of them must be accepted for the slug it was
// requested with. The refusals are then exercised by altering a recorded reply, so the
// envelope under test is always one a real transport produced.
// Run: npx tsx lib/__tests__/judge-response-core.test.ts

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JudgeReplyError, readJudgeReply, servedModelMatches } from "../judge-response-core";

let failures = 0;
let total = 0;
function check(name: string, cond: boolean, detail = ""): void {
  total++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  — ${detail}`}`);
  if (!cond) failures++;
}

const recordedRoot = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "openrouter", "recorded");
const EFFORT_FILES = ["effort-low.json", "effort-medium.json", "effort-high.json"];

function slugFor(dir: string): string {
  return dir.replaceAll("__", "/").replaceAll("--", ":");
}

function refusalOf(requested: string, body: unknown): string {
  try {
    readJudgeReply(requested, body);
    return "accepted";
  } catch (e) {
    return e instanceof JudgeReplyError ? e.refusal : `threw ${String(e)}`;
  }
}

const dirs = readdirSync(recordedRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
check("recorded replies exist to replay", dirs.length >= 20, String(dirs.length));

let replayed = 0;
let sample: { slug: string; body: any } | null = null;
for (const dir of dirs) {
  const slug = slugFor(dir);
  for (const file of EFFORT_FILES) {
    const body = JSON.parse(readFileSync(join(recordedRoot, dir, file), "utf8"));
    const outcome = refusalOf(slug, body);
    replayed++;
    if (outcome !== "accepted") check(`recorded reply accepted: ${slug} ${file}`, false, outcome);
    sample ??= { slug, body };
  }
}
check("every recorded reply is accepted for the slug it was requested with", failures === 0, `${replayed} replayed`);
check("all three efforts were replayed per recorded model", replayed === dirs.length * EFFORT_FILES.length, String(replayed));

const { slug, body } = sample!;
const altered = (patch: (b: any) => void): unknown => {
  const copy = JSON.parse(JSON.stringify(body));
  patch(copy);
  return copy;
};

check("a reply naming another vendor's model is refused as substituted",
  refusalOf(slug, altered((b) => { b.model = "some-other-vendor/another-model"; })) === "substituted");
check("a reply naming a sibling model of the same vendor is refused as substituted",
  refusalOf(slug, altered((b) => { b.model = `${b.model}-mini`; })) === "substituted");
check("a reply with no serving model is refused as unattributed",
  refusalOf(slug, altered((b) => { delete b.model; })) === "unattributed");
check("a reply cut off at the ceiling is refused as truncated",
  refusalOf(slug, altered((b) => { b.choices[0].finish_reason = "length"; })) === "truncated");
check("a reply with no content is refused as empty",
  refusalOf(slug, altered((b) => { b.choices[0].message.content = "   "; })) === "empty");
check("a non-object reply is refused as empty", refusalOf(slug, null) === "empty");

const refusalError = (patch: (b: any) => void): JudgeReplyError | null => {
  try { readJudgeReply(slug, altered(patch)); return null; } catch (e) { return e as JudgeReplyError; }
};
check("a cut-off reply is not retryable", refusalError((b) => { b.choices[0].finish_reason = "length"; })?.retryable === false);
check("a substituted reply is retryable", refusalError((b) => { b.model = "some-other-vendor/another-model"; })?.retryable === true);

// The documented redirect: an alias that resolves to a dated snapshot of itself.
check("an alias served by its dated snapshot matches", servedModelMatches("qwen/qwen3.8-max", "qwen/qwen3.8-max-0902"));
check("a full-date snapshot matches", servedModelMatches("vendor/model-2", "vendor/model-2-2026-03-18"));
check("a compact-date snapshot matches", servedModelMatches("vendor/model-2", "vendor/model-2-20260318"));
check("a routing variant is not part of the identity", servedModelMatches("vendor/model-2:nitro", "vendor/model-2"));
check("comparison ignores case and surrounding space", servedModelMatches(" Vendor/Model-2 ", "vendor/model-2"));
check("a word suffix names a different model", !servedModelMatches("vendor/model-2", "vendor/model-2-flash"));
check("a longer version number names a different model", !servedModelMatches("vendor/model-2", "vendor/model-2.5"));
check("a snapshot does not match the alias it came from in reverse", !servedModelMatches("vendor/model-2-0902", "vendor/model-2"));
check("another vendor never matches", !servedModelMatches("vendor/model-2", "other/model-2"));
check("an empty slug never matches", !servedModelMatches("vendor/model-2", "") && !servedModelMatches("", "vendor/model-2"));

console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILED"}  (${total} checks)`);
process.exit(failures === 0 ? 0 : 1);
