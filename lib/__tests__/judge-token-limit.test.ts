// Titration MCP — OpenRouter token ceiling and reply acceptance (no network: fetch is
// stubbed; ideal-model transport, because this only inspects the request the engine sends
// and how it treats the reply's envelope. The envelope rules themselves are proven against
// recorded real replies in judge-response-core.test.ts).
// A ceiling low enough for a reasoning model's thinking to use it up cuts off the
// answer, and the judge drops off the panel with invalid JSON.
// Run: npx tsx lib/__tests__/judge-token-limit.test.ts

export {};

process.env.OPENROUTER_API_KEY = "test-key-not-real";

const { callJudge } = await import("../judge");

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  — ${detail}`}`);
  if (!cond) failures++;
}

const JUDGE = { id: "x-ai/grok-4.7", family: "x-ai", door: "openrouter", model: "x-ai/grok-4.7", effort: "high" } as const;

let body: { model?: string; max_tokens?: number; reasoning?: { effort?: string } } = {};
let calls = 0;
let reply: (requested: string) => unknown = (requested) => ({
  model: requested,
  choices: [{ finish_reason: "stop", message: { content: '{"label":"PASS"}' } }],
});
globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
  calls++;
  body = JSON.parse(init.body);
  return new Response(JSON.stringify(reply(String(body.model))), { status: 200 });
}) as unknown as typeof fetch;

const answer = await callJudge(JUDGE, "system", "user");

check("the stubbed call returns the parsed answer", answer?.label === "PASS", JSON.stringify(answer));
check("the effort is still sent", body.reasoning?.effort === "high", JSON.stringify(body));
check("the ceiling leaves room for thinking and the answer", body.max_tokens === 16_000, String(body.max_tokens));

async function refusal(): Promise<string> {
  calls = 0;
  try {
    await callJudge(JUDGE, "system", "user");
    return "";
  } catch (e) {
    return String((e as Error)?.message ?? e);
  }
}

// A reply served by another model is refused, after the one retry a reroute earns.
reply = () => ({ model: "openai/gpt-6-sol", choices: [{ finish_reason: "stop", message: { content: '{"label":"PASS"}' } }] });
const substituted = await refusal();
check("a reply served by a different model is refused", /different model/.test(substituted), substituted);
check("a substituted reply is retried once", calls === 2, String(calls));

// A reply that does not say which model served it cannot be attributed to the judge.
reply = () => ({ choices: [{ finish_reason: "stop", message: { content: '{"label":"PASS"}' } }] });
const unattributed = await refusal();
check("a reply that names no serving model is refused", /did not name the model/.test(unattributed), unattributed);

// A reply cut off at the ceiling is refused even though its JSON happens to parse, and
// it is not retried: at temperature 0 the second attempt is cut off in the same place.
reply = (requested) => ({ model: requested, choices: [{ finish_reason: "length", message: { content: '{"label":"PASS"}' } }] });
const truncated = await refusal();
check("a reply cut off at the ceiling is refused", /cut off/.test(truncated), truncated);
check("a cut-off reply is not retried", calls === 1, String(calls));

console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILED"}`);
process.exit(failures === 0 ? 0 : 1);
