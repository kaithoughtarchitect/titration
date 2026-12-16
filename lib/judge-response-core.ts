// Titration MCP — what an OpenRouter judge reply must prove before it counts (PURE,
// import-free, offline-tested).
//
// THE GAP THIS CLOSES: the panel lock pins which judge was ASKED. Nothing checked which
// model ANSWERED. A router can serve a request from a different model than the one named
// (a redirect, a fallback, a capacity reroute), and a reply can stop at the token ceiling
// with its JSON still parseable. Either way a vote was being counted for a judge that did
// not cast it, or for an answer that was never finished — and the cross-vendor guarantee
// rested on the request alone.
//
// The rule, read from the recorded transport fixtures (lib/__tests__/fixtures/openrouter):
// every recorded reply names its serving model, and that name equals the requested slug
// exactly. The one documented exception is an alias that resolves to a dated snapshot of
// itself (`qwen/qwen3.8-max` → `qwen/qwen3.8-max-0902`). So a reply is accepted only when
// the served model is the requested slug, or the requested slug plus a snapshot suffix.
// Anything else — another vendor, a sibling model, no model named at all — is refused, and
// the judge drops off the panel like any other failed call.

export type JudgeReplyRefusal = "empty" | "truncated" | "unattributed" | "substituted";

export class JudgeReplyError extends Error {
  constructor(
    readonly refusal: JudgeReplyRefusal,
    message: string,
    /** A reroute can clear on a second attempt; a reply cut off at temperature 0 will be cut off again. */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "JudgeReplyError";
  }
}

// A routing variant (`:nitro`, `:free`) selects how the same model is served, never a
// different model, so it is not part of the identity being compared.
function modelIdentity(slug: string): string {
  const trimmed = slug.trim().toLowerCase();
  const colon = trimmed.indexOf(":");
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

// A snapshot suffix is a date or build stamp: digits, optionally grouped by dashes
// (`-0902`, `-20260318`, `-2026-03-18`). A word suffix (`-mini`, `-flash`, `-pro`) names a
// different model and never matches.
const SNAPSHOT_SUFFIX = /^-\d{3,8}(-\d{2}){0,2}$/;

export function servedModelMatches(requested: string, served: string): boolean {
  const want = modelIdentity(requested);
  const got = modelIdentity(served);
  if (!want || !got) return false;
  if (got === want) return true;
  return got.startsWith(want) && SNAPSHOT_SUFFIX.test(got.slice(want.length));
}

// Returns the answer text of one chat-completion reply, or throws a typed refusal.
// `body` is the parsed response; nothing here trusts its shape.
export function readJudgeReply(requestedModel: string, body: unknown): string {
  const reply = (body && typeof body === "object" ? body : {}) as {
    model?: unknown;
    choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } } | undefined>;
  };
  const choice = Array.isArray(reply.choices) ? reply.choices[0] : undefined;
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new JudgeReplyError("empty", "OpenRouter returned empty content", true);
  }
  if (choice?.finish_reason === "length") {
    throw new JudgeReplyError(
      "truncated",
      `judge answer was cut off at the token ceiling (model ${requestedModel}); an unfinished answer is not a vote`,
      false,
    );
  }
  const served = typeof reply.model === "string" ? reply.model.trim() : "";
  if (!served) {
    throw new JudgeReplyError(
      "unattributed",
      `judge reply did not name the model that served it (asked for ${requestedModel}); an unattributed answer is not a vote`,
      true,
    );
  }
  if (!servedModelMatches(requestedModel, served)) {
    throw new JudgeReplyError(
      "substituted",
      `judge was served by a different model than the panel names (asked for ${requestedModel}, answered by ${served}); the vote is refused. If ${requestedModel} is an alias or a router, name the exact model it resolves to`,
      true,
    );
  }
  return content;
}
