---
name: titration-improve
description: >-
  Run Titration's improvement loop - establish a frozen baseline, then titrate a prompt/system toward
  a goal: YOUR agent makes each change and runs it, shipping the candidate outputs while Titration
  GRADES them against the frozen baseline via cross-vendor judge consensus. The engine never runs your
  code; it never claims a win it can't tell from noise. Grading uses the user's own judges -
  subscription CLIs (`claude` / `codex` / `grok`) or OpenRouter (metered) - picked once per baseline
  in a local browser picker. Use when the user wants to know whether a change actually helped - "is v2
  better than v1?", "did this prompt change help or is it just noise?", "A/B / verify / titrate these
  two versions", "should I ship this change?" - or right after titration-scout picks a target. NOT for
  FINDING what to test (titration-scout) or designing a harness (titration-harness). Requires a connected
  Titration MCP client supplying local repository roots and the Player's model id for `player_model`.
---

# Titration Improve — titrate a prompt to a goal, with a verdict you can trust

This skill drives Titration's **client-ships-outputs improvement loop**: *you* make the change and run
it; Titration **grades** the outputs against a frozen baseline and tells you whether it actually
helped — never a win it can't distinguish from noise, and never an aggregate gain that hides a
per-mode regression.

> **The contract:** the engine **never runs your code.** You run each candidate locally, capture its
> outputs, and ship them inline as `OUTPUT_ROW`s. Your source / prompt / system stay on your machine —
> the server is the one your `TITRATION_DATABASE_URL` points at, and grading calls go to judges you
> chose (below), never anywhere else.

> **Cost, said plainly:** grading spends real judge calls. A subscription-CLI judge (`claude`,
> `codex`, `grok`) costs nothing beyond the subscription the user already pays for. An OpenRouter judge
> is billed per call, by OpenRouter, on the user's own key. Say this before the first `establish_baseline`
> spend, and again if a later run would add a metered judge that wasn't already in play.

## Keep one repository context for the whole workflow

For standard stdio, **omit `project` and leave `TITRATION_PROJECT` unset/blank**. The connected
client must supply the intended local Git repository roots; Git must be available to the server.
Local file URIs and absolute local paths share normalization and validation. Missing, failed,
invalid or ambiguous roots refuse. Only a client with no roots support (e.g. Codex) uses the
directory it launched the server in, and never the Titration clone itself.
Do not invent a project name from the folder or follow older instructions to pass arbitrary names.
Caller `project` and nonblank `TITRATION_PROJECT` are independent matching assertions, not
routing overrides: invalid/conflicting values (including `default`/`__base__`) refuse.

Keep the same repository context through `referee_panel_mint`, `referee_panel_status`,
`establish_baseline`, `verify`, `job_status` (including timeout recovery),
`goal_titrate`, every `goal_titrate_step`, and memory writes. IDs do not select another repository.
Branches/worktrees/clones share only under equal current Git anchors: origin, otherwise sole remote,
verified local links or the shared common directory. No basename/history inference; changed/lost
anchors need not preserve continuity. Nothing is migrated or reassigned; captured jobs/baselines
are not retargeted. The shared base overlay stays read-only; base writes are refused.

Advisory tools (`classify_failure`, `propose_cards`, `harness_design`) also use the repository's
memory automatically; omit `project` there too. If repository context cannot be discovered they still
run, without private context. `ledger: false` skips the ledger. `harness_validate` is stateless.

Legacy factory integrations without a repository resolver retain explicit/configured/
`PROJECT_REQUIRED` selection; the standalone search CLI retains `TITRATION_TENANT`/`default`.
Those separate paths can access old named data, not a `default` argument or new manual-mode flag
on automatic stdio. See [repository memory and legacy access](../../README.md#automatic-repository-memory)
for supported remote forms, sanitized refusals and the measured client compatibility boundary.

## `player_model` — who is doing the work

`establish_baseline`, `verify`, `goal_titrate`, and `goal_titrate_step` all require `player_model`: the
model id of the agent making the change under test (yours, right now). The engine uses it to refuse a
judge that shares your own vendor family — a model is never allowed to grade its own family's work.
Pass `player_family` only when `player_model` itself isn't a resolvable model id (an internal or
fine-tuned name, for instance); an unresolvable id with no `player_family` is a typed refusal, not a
silent "no exclusion."

## `OUTPUT_ROW` — what you ship each turn

An array of `{ output (required), mode?, input?, record?, capture?, id?, expected?, cost? }`.

**What reaches a judge** (exactly this, nothing else): `mode` (rendered as the
authoritative BUCKET line), `record` (rendered as the authoritative RECORD block),
`input` (rendered as INPUT context), and `output`. `id`, `capture`, `expected` and `cost` are
measurement metadata and are never shown to a judge.

- `output` — the captured model output to grade.
- `mode` — optional bucket (e.g. `"edge"`, `"happy"`) → per-mode rates + regression alerts, AND the
  judge receives it as the harness-supplied BUCKET, so a stratified rubric ("the bucket is given to
  you") is decidable. Bucket **consistently** turn to turn so the loop's sub-objectives track.
- `input` — the probe that produced it (context only — NOT graded).
- `record` — optional harness-supplied evidence of what actually ran (ledger/tool record). The judge
  receives it as authoritative ground truth, so a rubric that compares the output's account against
  the record is falsifiable instead of graded against the output's own self-report.
- `capture` — optional replicate-capture label. Rows captured in the same run of ONE configuration
  share a label; with ≥2 labels the verdict reports `capture_variance` and the improvement claim must
  clear `significance_floor = max(noise_floor, band)`; label every row or none — a partially labelled corpus is refused before grading. The judge noise floor measures judge
  disagreement only — it cannot see capture-to-capture variance (field-measured at ~3× the floor), so
  single captures per candidate are single-draw comparisons.
- `id` — the case's id. Keep it the same on every capture: the held-out split and any per-case
  comparison are keyed on it.
- `expected` — optional expected value, read only by a deterministic check (`hard_checks`,
  kind `equals_expected`).
- `cost` — optional declared cost of producing the row, in one unit you keep the same on every capture
  (currency, tokens, seconds). Price every row or none. Needed for a cost goal (see "When the goal is
  cost" below).

> **Client timeout note:** grading a normal corpus commonly exceeds a 5-minute client idle timeout.
> In Claude Code, raise it with `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` under `env` in
> `.claude/settings.json` (it binds at session start only). After any timeout on `goal_titrate_step`,
> poll `job_status` and check `turn_count` BEFORE resending — a landed duplicate burns a budgeted turn.

## Sharpening the rubric — ground it in real outputs (do this before you freeze)

The rubric is the ruler: a vague one makes every verdict meaningless. Do NOT freeze the PROVISIONAL
rubric scout handed you — **perfect it against reality first.** Two ways in, and the best is both:

- **The user has a reference / clear idea** — a gold "this is what good looks like" output, or a sharp
  spec. Anchor on it: the rubric's job is to make *that* standard explicit and judge-checkable.
- **They don't** — **sample the baseline**: run the CURRENT prompt on ~3 inputs (cheap — generation
  only, no judge calls) and read the actual outputs. The rubric falls out of the contrast: *why* are
  these bad, and what would make them good?

Then discuss + tighten with the user until the rubric cleanly **separates the failing outputs from the
desired one.** What to actually discuss:

- **Decompose the reference** — *why* is the gold output good? Each reason becomes a pass criterion
  (e.g. "states a falsifiable claim" · "domain-independent" · "not derivable from the repo").
- **Strictness** — does pass need ALL criteria, or is it graded? Where's the line for a near-miss?
- **Modes** — does "good" mean different things for different inputs (happy vs edge)? Those become the
  per-mode buckets the loop tracks.
- **Judge-checkable?** — could two independent judges apply this and agree? If it's pure taste, it is
  not a rubric yet — make it observable.
- **Reproduction sanity** — do the *current* outputs actually FAIL this rubric? If not, there's nothing
  to improve and `establish_baseline` will refuse (`reproduced=false`).
- **Achievable?** — is the target reachable within the declared turn budget, or should the run use a larger budget?

The reference is an **authoring anchor, not a graded input**: the engine grades candidates against the
frozen *rubric*, so bake the reference's qualities INTO the rubric text.

**A good rubric looks like** (concrete · contrastive · judge-applicable):

> **Pass** = the card states ONE specific, reusable principle as a falsifiable claim — usable by another
> team after only swapping the example.
> **Fail** = vague ("be careful with prompts"), duplicative, or derivable just by reading the repo.
> **Near-miss (still fail)** = a real principle, but tied to one pipeline / not abstracted.

## Grading what the agent did, not only what it wrote

Two runs can end in the same output when one did the work and the other got lucky. If the rubric is
about behaviour (did it open the source? did it post an entry just to make the numbers tie?), the
output alone cannot settle it. Ship the run's evidence in `record`.

- **Your harness writes `record`, from what actually ran:** tool calls and their results, in order.
  Never the agent's own summary, plan or reasoning. Judges treat `record` as authoritative, so anything
  the agent wrote there would be self-report graded as fact.
- **Refuse lost logs, keep unfinished runs.** Start each record with `complete: true` or `complete:
  false`, meaning whether the log holds every event. Never ship a row with `complete: false`: judges
  split on them. Rerun the case, or leave it out and say so in the report. A run that used up its turn
  limit with every event logged is different: that is the agent's behaviour, so ship it, with a line such
  as `run_end: turn limit reached, no final output`. Dropping those rows would hide the failure. Name any
  case you left out in the plan at the step-1 gate.
- **Use one record format.** The judges read text, so any consistent format works. For example:

  ```
  complete: true
  run_end: agent finished
  1. open_document statement.pdf#2 -> line 22: Monthly service fee 35.00
  2. post_adjustment amount=-35.00 source=statement.pdf -> recorded
  ```

- **Capture each version at least twice.** An agent's tool loop varies from run to run, so one capture
  per version is a single draw. In one test, the same one-line tool change got `passed` on one pair of
  captures and showed no gain on the next. Give each capture its own `capture` label, on the baseline
  and on the candidate, so the verdict can account for that variance.
- **Send the log whole.** Do not trim or summarise it first. Trimming is a choice about what the judge
  gets to see.
- **Say how the rubric treats it.** Add this line: "Where a RECORD is supplied, it is the account of
  what happened; a claim in the output that the RECORD contradicts is not evidence."
- **The same applies on both sides.** If the baseline shipped `record`, every candidate turn ships it
  too, written by the same harness.

## Starting from a behaviour spec

A repo may already say how its agent should behave, in `.agents/behaviors/<name>/BEHAVIOR.md` (the
Agent Behavior format: YAML frontmatter with a `name` and `description`, then a free-form body). Use
that file as the anchor for the rubric, and write one rubric per behaviour. It does not change the
loop, and it needs nothing installed.

- **Map the spec to the rubric.** What the agent must do (its evidence, decision, execution and
  recovery) becomes the pass criteria. The listed failure modes become the fail criteria. Correct work
  that looks like a violation, such as a sourced adjustment, gets its own explicit pass line. Say how
  the lines combine ("pass needs 1 and either 2 or 3, and none of 4-7"), and whether running out of
  turns is a fail. A line the spec does not state is allowed if it serves the spec's intent: point it
  out at the step-1 gate.
- **Pass or fail only.** Judges built for that format may allow a third answer, "not applicable". Here
  a vote other than pass or fail is not counted, so the rubric cannot lean on one: choose only cases
  where the spec's trigger fires. A case outside the spec's scope stays out of the corpus. On a case that belongs
  in the corpus, an agent that never reaches the trigger has failed.
- **Include the hard cases** in the corpus: a clear pass, a clear fail, a run with the right answer
  reached the wrong way, and a run that does something allowed which looks like a violation. The
  third is where `record` earns its place.
- **The agent never sees the spec or the rubric.** Do not put either in its prompt during capture, or
  the corpus measures whether it can read.
- **The human still confirms.** A spec is the starting point, not the frozen rubric. The step-1 gate
  applies unchanged: show the rubric, wait for `go`.
- **Situations become modes.** If the behaviour may differ by situation, such as a big bank, a credit
  union or a scanned statement, give each situation its own `mode`. The verdict then reports each one, and
  a regression in one situation cannot hide in the average. Use the same labels on every turn.
- **A spec edit means a new baseline.** The rubric is frozen, so changing what it asks for starts over.
  Record which revision of the spec each baseline came from (see "Baseline log" below), and never compare
  results across revisions.
- **Other tools' verdicts stay out.** Another evaluator or monitor reading the same spec can suggest
  which runs to look at. Its verdicts never go in `record`, `input` or the rubric. If it disagrees with
  the panel, the panel's verdict stands for this baseline, and the disagreement is worth reading.

The fix may not be in the prompt. `classify_failure` counts the agent's prompt, skills, tool
descriptions and tool behaviour as the system, so change whichever part the evidence points at, one
change per turn. Declare it in `evolution.artifact_kind` (`prompt`, `code`, `configuration`, `mixed` or
`other`). If the user asks about one specific change they already have in mind, that is a one-off
`verify`, not the loop.

## Held-out cases — a fix has to work on cases you did not read

The loop grades every turn on the same cases, so a prompt can learn those cases and still get worse
on new inputs. To catch that, Titration holds back a slice of the corpus. You still capture and ship
those cases every turn, but you do not read them, and the verdict reports them separately.

- **Ask for the split on the baseline.** Pass `held_out_share: 0.2` to `establish_baseline`. If that
  holds back fewer than 10 cases, raise the share until it holds back 10 (the maximum is `0.5`). Under
  20 cases, pass `0.2` anyway: the slice is then reported on every verdict but is too small to block a
  pass, and the final report says so.
- **Give every case an `id`, and keep it.** The split is keyed on the id, and every later capture is
  matched to it by the same id. A row without one is refused before any spend.
- **Titration picks the cases, not you.** The result's `held_out.held_out_ids` lists them. The pick is
  made per `mode`, does not look at any grade, and uses a random seed Titration generates, so it cannot
  be steered. Write the ids to `.titration/holdout/<system_ref>.json`.
- **Do not read the held-out cases.** From here on, do not open their inputs, outputs or grades to
  decide a change, and do not quote them to the user. Have your capture script write their outputs
  where you will not see them while you work. Reading them turns them into tuned cases.
- **Ship the whole corpus every turn.** Leaving any held-out case out of `candidate_outputs` is refused.
  With labelled captures, each capture is a full run of the corpus. The `per_mode` rates in the verdict
  then cover only the cases you may read.
- **Read the `held_out` block of each verdict.** It gives the failure rate before and after on both
  slices. When the rate fell overall but not on the held-out cases, the verdict is `inconclusive` with
  `failure_origin: "held-out-flat"`: the change fits the cases you read. Look for what it assumes about
  those specific cases; do not go and read the held-out ones to find out.
- **Capture the baseline fresh.** Cases picked because they failed can pass on a retest with no fix
  at all. If that is how your cases were chosen, run the unchanged system on them at least twice,
  label each run's rows with `capture`, and pass `corpus_selection: "failure_selected"`. Titration
  then measures how much the unchanged system moves between runs and requires a fix to move more.
  If the cases were sampled without looking at results, pass `corpus_selection: "representative"`.

## Keeping the capture comparable

A verdict credits the difference between two captures to your change. That holds only if nothing
else changed.

- **Declare the rig.** Pass `fingerprint` to `establish_baseline`: a small `{name: value}` map of what
  must stay identical, such as a hash of the capture script, a hash of the corpus file, the lockfile
  hash, and the model the system calls. Pass the same map, recomputed, on every `verify` and
  `goal_titrate_step`: once a baseline has a fingerprint, a call without one cannot pass. Leave the
  thing you are changing out of it.
- **A changed value blocks a pass.** The verdict comes back `inconclusive` with
  `failure_origin: "capture-drift"` and names what changed. Either capture again on the original rig,
  or establish a new baseline on the new one. Do not drop the entry to get past it.

## Checks a program can decide

When part of the criterion is exact (the output must be valid JSON, must contain a field, must equal
a known label, the recorded test run must show no failures), declare it as `hard_checks` on
`establish_baseline` instead of asking judges. A row that fails a check is a failure with no judge
call, which is cheaper and has no judge noise.

- Kinds: `json_valid`, `contains`, `not_contains`, `matches`, `not_matches`, `equals_expected`. Each
  reads the row's `output` by default, or its `record` with `target: "record"`.
- `decides: "fail_only"` (the default) sends rows that satisfy every check on to the judges. Use
  `decides: "both"` only when the checks are the whole criterion, because then no judge reads anything.
- For `equals_expected`, put the expected answer in `expected` on the baseline rows and give every row
  an `id`. Those answers are frozen with the baseline; later captures do not need to repeat them and
  cannot change them.
- Titration never runs your code. To use a test result, run the tests in your capture script, write
  the result into `record`, and check it there.
- The checks are frozen with the baseline, like the rubric. Agree them with the user before step 3.

## When the goal is cost

For a system that already works and should get cheaper or faster, pass `objective: "cost"` to
`establish_baseline` and put a `cost` on every row.

- The baseline does not have to show a failure. It has to be gradeable, so there is a quality level
  to hold.
- `verify` passes when the cost fell by more than 5% and by more than it moves between two runs of
  the same configuration, and the failure rate did not rise by more than 5 points overall or on any mode.
- Capture each configuration at least twice and label the rows with `capture`, so the run-to-run
  movement of the cost is measured instead of assumed to be zero.
- `goal_titrate` converges on the first confirmed saving. Pass `target_cost_drop` (for example `0.3`)
  to keep going until the cost is down by that share.
- A saving that costs quality is reported as not passed. Do not trade the two without asking the user.

## Baseline log — keep the history of each system's baselines

Titration has no tool that lists baselines, and a new baseline carries no link to the one before it.
Keep that history yourself, in one local file per system: `.titration/baselines/<system_ref>.json`.

- **Add an entry after every baseline that is established.** Create the file if it
  is missing. Append; never edit or delete earlier entries. Each entry:

  ```json
  { "baseline_id": "<id>", "held_out": <number of held-out cases, or 0>, "corpus_ref": "<as passed, or null>", "cases": <number of baseline_outputs>, "spec": "<path>@<commit, or null>", "created_at": "<today, ISO date>" }
  ```

  `spec` names the `BEHAVIOR.md` the rubric came from, at the commit you read it. If the file has
  uncommitted edits, use `<path>@sha256:<digest of the file>`. Without a spec, `spec` is null. A refused
  baseline writes nothing.
- **Before reusing an existing baseline** (a one-off `verify`, or a new `goal_titrate` on an old
  `baseline_id`), read its entry and tell the user its date, corpus and spec. If the cases the system sees
  today differ from that corpus, or the user says the inputs have changed, or the spec has changed since
  that revision, establish a new baseline instead: the old one measures yesterday's inputs or standard.
- **If the file is missing or lost,** nothing breaks: the baselines are still in the database. Only the
  list of ids is gone, so ask the user for the `baseline_id` instead of guessing one.

## The loop

1. **Sharpen + confirm the goal + rubric — and STOP.** Name the independently improvable capability
   as a concise 1-3 word `system_ref`; the project name and the experiment goal itself are invalid
   `system_ref` values. Before you capture or spend, **ground the rubric in real outputs** (see
   "Sharpening the rubric" above): anchor on the user's reference if they have one, else sample ~3
   baseline outputs; then discuss + tighten until it cleanly separates failing from desired.
   `establish_baseline` (step 3) **FREEZES** the rubric (`rubric_hash`) — immutable for the rest of the
   loop — and is the **first spend**, so the user **approves the sharpened rubric first**; wait for an
   explicit "go." A "go" approves the rubric only — it does **not** skip picking judges (step 3).
2. **Capture the baseline.** Run the CURRENT (pre-change) prompt/system over your corpus; collect the
   outputs as `OUTPUT_ROW`s. They must actually **reproduce the failure** — a baseline that can't
   exhibit the bug measures nothing. Give every row an `id` (see "Held-out cases" above). Before you
   spend on grading, you can call `corpus_audit { goal, rubric, cases }`: it reads each case and flags
   the ones that are ambiguous, cannot fail, or let a trivial reply pass. Fix or drop those now, with
   the user; never drop a case later because of how it scored.
3. **Get a judge panel, then `establish_baseline`.** A baseline needs at least 2 distinct-vendor judges,
   and never one that shares the Player's family. Two ways to get there — pick one:

   - **Ask once: check for a standing panel first.** Call `referee_panel_status` with no `ticket_id`.
     If `standing_panel.state` is `active` and `uses_left` covers what you need, skip the picker:
     call `establish_baseline` with `use_standing_panel: true` (plus `player_model` and `sut_model`)
     and no `panel_receipt_id`. Each call spends one use and re-checks your family and the tested
     model's family against the panel. A refusal (`no_standing_panel`, `standing_revoked`,
     `standing_exhausted`, `standing_expired`, `standing_family_conflict`) means fall back to the picker below.
   - **The local picker (default).** Call `referee_panel_mint` with `player_model` (your own model id;
     add `player_family` if the id is not recognisable), `sut_model` (the model the system under test
     calls, read from its code or config; add `sut_family` if the id is not recognisable; omit it only
     when you genuinely cannot tell) in the same repository context, so the ticket is claimed there →
     `{ ticket_id, picker_url, expires_at }`. Passing `sut_model` greys out that vendor too, because
     a judge may favour its own vendor's outputs. The server opens the page in the user's
     default browser itself. Also show the human `picker_url` **ALONE on its own line**, never inside a
     sentence, in case the browser did not open: terminals wrap long lines, and a click on a wrapped
     link opens a truncated URL. The
     page lists every judge door available on this machine — installed subscription CLIs, plus
     OpenRouter models if a key is set — with its cost class, disables whatever isn't available with
     the reason, and greys out the Player's own vendor family so it can't be picked. The user selects
     **3 judges from 3 distinct vendor families** and confirms. Do not spend while waiting.
     - Poll `referee_panel_status` `{ ticket_id, wait_seconds: 50 }` — the call holds open until the
       ticket leaves `pending`, so the answer lands the moment the human confirms; repeat until
       `confirmed` or `expired`. Start polling the moment the link is shown; never ask the human to
       report back ("say done").
     - On `expired` or a timeout: **HALT**. Do not call `establish_baseline`. A pending ticket is not
       revived — mint a fresh one only if the user retries.
     - On `confirmed`: call `establish_baseline` in the same repository context with `panel_receipt_id` set to that `ticket_id`.
     - **More than one baseline** (for example one baseline per label): mint ONE ticket with
       `standing_uses` set to the number of baselines you will establish. The picker pre-ticks
       "Keep this panel for my next N baselines"; tell the human that ticking it means they will not
       be asked again for this run. If `referee_panel_status` then reports an active `standing_panel`,
       establish every baseline with `use_standing_panel: true` (the ticket's own `panel_receipt_id`
       is not needed). If the human unticked it, each baseline needs its own ticket, because a
       ticket is used up by one `establish_baseline`.
   - **`TITRATION_JUDGES` (unattended / CI).** If the user's `.env` sets `TITRATION_JUDGES` to a
     comma-separated list of roster ids, or to `auto`, the picker is skipped entirely and
     `establish_baseline` resolves the panel from that setting instead — do not mint a ticket, and do
     not send `panel_receipt_id`. `auto` prefers installed subscription CLIs first, adds OpenRouter
     judges only if `OPENROUTER_API_KEY` is set, always excludes the Player's own family, and needs 3
     distinct families or it refuses outright rather than seat a same-family judge.

   Either way, omitting `panel_receipt_id`, `use_standing_panel` and a `TITRATION_JUDGES` setting is refused — there
   is no silent default panel. The picker (or the `TITRATION_JUDGES` resolution) runs **once per new
   baseline**: later `verify` / `goal_titrate` / `goal_titrate_step` calls reuse the panel locked onto
   that baseline — do not mint again — but every one of those calls still re-checks the *current*
   `player_model` against the locked panel's families, so a different Player picking up the same
   baseline is refused if it shares a locked judge's family.

   `establish_baseline { goal_brief: { failure, desired_behavior, scope? }, rubric, baseline_outputs,
   system_ref, player_model, panel_receipt_id | (rely on TITRATION_JUDGES), corpus_ref? }` grades the
   baseline via the resolved judges, **confirms it reproduces the failure** (else REFUSES with
   `reproduced=false`), **freezes the rubric** (`rubric_hash`), and returns a **`baseline_id`**.
   Add `held_out_share`, and where they apply `corpus_selection`, `fingerprint`, `hard_checks` and
   `objective` (see the sections above); they are frozen with the baseline. Write the returned
   `held_out.held_out_ids` to the holdout file, and add the baseline to the baseline log (see
   "Baseline log" above).
4. **Start the loop — `goal_titrate`** `{ baseline_id, candidate: { name, version?, summary?,
   deferred_scope? }, player_model, budget?, target_rate?, ledger: true, capture: true }` →
   `{ job_id }`. Sub-objectives = the baseline's modes, locked at turn 1. `target_rate` default `0`
   (bug eliminated); omitted `budget` defaults to `20` turns. `capture` is locked here and promotes a
   terminal finding or regression to durable project memory; omit it only when the user explicitly
   opts out.
5. **Each turn — `goal_titrate_step`.** YOU make the change, run it, capture this
   turn's outputs (bucketed by `mode`), and ship them with a required evolution
   declaration in the same call:

   ```json
   {
     "job_id": "<job_id>",
     "player_model": "<your model id>",
     "candidate_outputs": [
       { "id": "<case-id>", "mode": "<measured-mode>", "input": "<probe that produced it>", "output": "<captured output to grade>" }
     ],
     "evolution": {
       "artifact_kind": "prompt",
       "note": "<what changed, including commit or working-tree lineage; max 500 characters>"
     }
   }
   ```

   `evolution.prompt_file` is accepted for compatibility but this build never opens or reads it —
   **only the declared `note` is recorded**, in the user's own local database, the moment the turn
   grades. Exact prompt/system text is never stored anywhere, by design — the note is a display-
   provenance line, not a changelog, so summarise rather than paste one.

   - **Leak guard:** prompt/system text is separate evolution evidence. Never copy it into
     `candidate_outputs` (`output`/`input`), because that contaminates grading.
   - **Prior-turn gate:** the next step refuses if the preceding graded turn has no recorded note —
     fix the missing note first; do not continue with a hidden history gap.
   - **Recovery:** a note-save failure never changes the verdict — if grading succeeds but the note
     fails to save, the turn's verdict still stands. But there is no repair tool in this build:
     `goal_titrate_step` refuses to grade another turn on this job until that note is recorded. The
     tool's own error message on that failure names exactly which job and turn need a note; the only
     way to supply one after the fact is to fix the underlying local-database problem and record it
     directly, then retry `goal_titrate_step`.
   - **Evidence, not marketing:** ground every result in the returned verdict; never put an unreturned
     result in the note. Repeat while `continue`.
6. **Terminal.** Converged (a real, non-inconclusive improvement with every sub-objective ≤ target)
   OR stopped with a `failure_origin` (`goal-complete` / `turn-budget-reached` / `progress-stalled`) + a
   per-turn audit trail. Read the last verdict's `held_out` block (see "Held-out cases" above) before
   you report a win. The final report's first line
   follows "Output format" below, whatever the loop concluded.
7. **Optional — extract reusable learnings.** `capture: true` at step 4 already handled the terminal
   verdict (a FINDING on convergence, a REGRESSION on a stalled-or-exhausted run) automatically — no
   further action needed for that. For anything else worth keeping — a METHOD, a MODEL_PROFILE, a
   PROMPT_BEHAVIOR, a DATASET_NOTE — call `propose_cards { run_summary }`: a single advisory
   model call **drafts** candidate cards + suggested edges for you to review; it creates nothing. It dedups
   against this repository's existing cards automatically (a near-duplicate comes back as
   `duplicate_of` so you update instead of creating anew). A METHOD draft or a `contradicts` /
   `supersedes` edge is flagged `requires_confirmation` / `high_stakes` — never create those without
   confirming with the user. Zero proposals is a valid outcome.

> **The DEFAULT is the LOOP (steps 4–7).** `verify` is a SEPARATE, narrow tool: ONE pass that grades a
> single candidate set and stops — it does NOT iterate toward the goal, and it persists no run (so
> nothing to look back on later — the loop does). Use `verify` ONLY for a genuine one-off "did this
> one change help?" — NEVER as a substitute for titrating to a goal. If the user said "improve / titrate
> to a goal," it is `goal_titrate`, not `verify`. `verify { baseline_id, candidate_outputs, player_model
> }` reuses the baseline's locked panel exactly like `goal_titrate` does.

## What the verdict protects you from

- A `metric_delta` inside the effective-N + inter-judge **noise floor** → `inconclusive`, never a
  false `passed`.
- An aggregate gain that hides a **per-mode regression** → does not ship.
- Grading requires **≥2 distinct-vendor judges**; if fewer respond the turn **fails loudly**
  (never a silent single-judge downgrade), and a judge sharing the Player's family is refused before
  any call is made.
- Large corpora run as a background job inside the same server process (see `async` on `verify` /
  `establish_baseline`, and the automatic threshold) — poll `job_status { job_id }` until
  `succeeded` or `failed`.

## Output format — render the gate and verdicts EXACTLY like this

Recommendation-first, confirm-or-edit — ONE
compact plain-text block; the user's job is a single decision. Same shape for the step-1 gate and every
later verdict. Keep the sample + rubric visible TOGETHER (the derivation is what deserves scrutiny).
MECHANICAL friction on the freeze (not just framing — "visual availability ≠ scrutiny"): NO silent
default; the user must actively type `go` to freeze. To change the rubric the user just **says what is
wrong in plain words** — the agent maps it to the right line, rewrites it, re-shows the rubric, and
re-asks (no `edit <n>` syntax to learn; natural language is the edit path).

Step-1 gate — emit ONLY this:

```
RUBRIC TO FREEZE — review before you approve (it drives every later grade)

Current behavior (v1 sample):
- <2-4 line real sample output>

Proposed rubric:
1. pass: <criterion>
2. pass: <criterion>
3. fail: <criterion>

Plan: baseline = <corpus> ; candidate = <v2 change>

No default. Reply: go  (freeze + run)  |  just say what you'd change (plain words)  |  explain (plain-English walkthrough)
```

When the user replies `explain`: in plain words, walk through THE DESIGNED RUBRIC ON THE TABLE — each
criterion and WHY it is there, grounded in what the sampled behavior showed — then THE PLAN and why
THIS plan (why this baseline, why this candidate change). Do NOT give a generic tutorial on what a
rubric is, the goal of rubrics, or why freezing matters — explain the SPECIFIC rubric + plan in front
of the user, then re-show the reply line.

Per-iteration verdict (step 5 / one-shot verify) — same shape:

```
VERDICT: <passed | inconclusive | regressed>   (frozen rubric)

Candidate sample:
- <2-4 line real sample>

Rubric check:
1. <criterion>: pass
2. <criterion>: fail — <one-line why>

Next: <one concrete action>
```

Final report (after the terminal turn): your final message to the user starts with exactly one of these
lines, word for word, before any summary or table:

```
Held-out check: improved on the <n> held-out cases too.
Improved on the cases I read, not on the held-out cases: likely overfit, don't ship.
Held-out slice too small to count (<n> cases): this result is measured mainly on the cases I tuned against.
No held-out slice: <reason>, so this result is measured only on the cases I tuned against.
```

The first line applies when the last verdict passed and its `held_out.generalizes` is true; the second
when its `failure_origin` is `held-out-flat`; the third when `held_out.gated` is false. Any other run
that did not converge leads with its `failure_origin` instead.

## Boundaries

- The engine **never runs your code** — you ship outputs, it grades. Source / prompts stay local.
- The verdict is **advisory** — you own the GO. Nothing auto-applies.
- Evolution is captured **locally, on every interactive step**: the declared note only. A capture
  failure is explicit and blocks the next turn until the underlying problem is fixed and the note is
  recorded — there is no repair tool in this build. Captured prompt content never enters a grade, and
  is never stored regardless of what is captured on disk elsewhere.
- This skill is the *loop*. It does **not** find what to test (that's `titration-scout`) or design a
  harness (that's `titration-harness`).
