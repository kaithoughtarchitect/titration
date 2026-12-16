# <img src="docs/images/titration-logo.svg" alt="" width="36" height="36"> Titration

**Let your coding agent fix a prompt until it actually works, and prove it did.**

Point your agent at a prompt that misbehaves. It changes the prompt, reruns it, and Titration
grades every attempt against a baseline that doesn't move, with judges from *other* AI vendors.
The loop keeps going until the problem is gone, or until Titration tells you the prompt was never
the problem.

**Real run:** billing tickets wrongly marked urgent went from **90% → 0%** in one measured change
([worked example](examples/ticket-triage)).

**It can grade how an agent behaves, too.** Write the behaviour you expect in a
[`BEHAVIOR.md`](https://github.com/braintrustdata/agentbehavior), and get an independent
before-and-after verdict on it, using the agent's tool log as well as its final answer. This is new:
so far it has been tested on one simulated agent, so treat it as early
([how it works](skills/titration-improve/SKILL.md#starting-from-a-behaviour-spec)).

![The nine failure origins: only system-under-test means you should edit the prompt; the other eight are measurement, data, or pipeline problems](docs/images/nine-origins.png)

An open-source **MCP server** with 20 tools. Self-hosted. Configuration examples for Claude Code, Codex and Cursor.
[Five-slide overview (PDF)](docs/deck/titration-deck.pdf)

## Why you can trust the loop

An agent that iterates against a score will happily game the score. Titration is built so it can't:

- **Other vendors grade the work.** Your agent's own vendor is never on the judge panel, and a
  score needs judges from at least two vendor families to answer. Fewer, and the attempt is
  refused with the reason and never scored.
- **The baseline doesn't move.** A baseline freezes its rubric, its outputs and its judges, so
  "better" always means better against the same yardstick.
- **Noise is not a win.** A change inside the judges' disagreement band comes back
  `inconclusive`, never `passed`, and a gain that breaks another group of cases doesn't ship.
- **Learning the test is not a win.** Titration can hold back a slice of your cases that your
  agent doesn't read while it works. A gain that doesn't show up on that slice doesn't pass.
- **The judge that answered is the judge you picked.** Each judge reply names the model that
  produced it. A reply from a different model, or one cut off mid-answer, is thrown away.
- **It tells you when it isn't the prompt.** Every failure is classified into one of nine
  origins. Only one of them means "edit the prompt"; the others point at your test set, your
  rubric, your judges or the code around the model.
- **Memory that compounds.** What each run learns becomes searchable cards your agent can use
  next time, alongside a starter pack of 66 evaluation methods.
- **Yours.** Your Postgres, your keys, your judges. Nothing leaves your machine except the calls
  to the judge and embedding providers you choose.

---

## How it works

> "The first principle is that you must not fool yourself, and you are the easiest person to fool."
> (Richard Feynman)

> "When a measure becomes a target, it ceases to be a good measure."
> (Goodhart's law, as put by Marilyn Strathern)

![How Titration decides: three judges from three vendors classify the failure, a split must be argued rather than averaged, and only system-under-test routes to a prompt edit](docs/images/how-it-decides.png)

![How Titration measures the fix: one change at a time against a frozen baseline, graded by a cross-vendor panel, with findings kept as memory](docs/images/how-it-measures.png)

Titration never pulls or runs your code. Your agent sends the outputs it wants judged; Titration
grades only those declared outputs against the rubric. It runs as a local MCP server over stdio,
calls the judges you pick, and stores everything in your own Postgres.

## Quickstart (about 5 minutes)

You need **Node.js 22.11+**, **Git on the server process PATH** (for repository discovery),
**Docker**, and access to judges from **three vendor families
other than your agent's own** (a panel is three judges from three families, and your agent's
family never judges its own work).

- An **[OpenRouter](https://openrouter.ai) API key** covers this on its own (12 models across 9
  families) and also turns on memory search. This is the simplest start.
- The subscription CLIs can fill up to two seats at no per-call cost: `claude`
  (`npm i -g @anthropic-ai/claude-code`), `codex` (`npm i -g @openai/codex`), and `grok`.
  With them, a panel is typically two CLIs plus one OpenRouter model.

### Fastest: let your agent install it

Start Docker, then paste this into Claude Code, Codex or Cursor:

```text
Install Titration from https://github.com/kaithoughtarchitect/titration by following the
Quickstart in its README, including "Notes for an installing agent". Register it as an MCP
server for yourself, then tell me to restart you.
```

You approve its commands as it goes, give it your OpenRouter key if you have one, and restart
your agent at the end. MCP servers load when a session starts, so the agent cannot use
Titration in the session that installed it.

### By hand

Clone it into its own folder, not inside a project you want to measure:

```bash
git clone https://github.com/kaithoughtarchitect/titration.git
cd titration
docker compose up -d          # Postgres + pgvector on localhost:5432
npm install
cp .env.example .env          # then set OPENROUTER_API_KEY if you have one
npm run setup                 # applies the schema, loads the base starter pack
```

`npm run setup` is safe to re-run. Without an OpenRouter key it still loads the starter pack,
but card search (vector search) stays off until you add a key and run `npm run embed`.

#### Notes for an installing agent

- Check first: `node --version` is 22.11 or later, `git --version` works, and `docker info`
  succeeds. If Docker is not running, stop and ask the user to start it; do not try to install it.
- Clone into its own folder (for example `~/titration`), never inside the user's current project.
- If port 5432 is already in use, change the host side of `ports` in `docker-compose.yml` (for
  example `"55432:5432"`) and use the same port in `TITRATION_DATABASE_URL` in `.env`.
- Ask the user for an OpenRouter key and write it to `.env`. Without one, leave it blank; setup
  still succeeds.
- Setup has worked when it ends with `[setup] done` or the line saying the base is loaded but
  unembedded. Anything else is a failure: show the user the error.
- Register the server with the clone's absolute path, as shown under "Connect your agent" below,
  then tell the user to restart you.

### Connect your agent

The server speaks MCP over stdio. Point your client at `server/server.ts` in your clone
(replace the path). These are configuration examples, not client certifications: local or
global configuration works when that connection supplies the correct local repository roots, or
(for clients without roots support) launches the server in the project directory:

**Claude Code**

```bash
claude mcp add --scope user titration -- npx tsx /absolute/path/to/titration/server/server.ts
```

`--scope user` makes it available in every project. Without it, Claude Code registers the
server only for the folder you ran the command in.

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.titration]
command = "npx"
args = ["tsx", "/absolute/path/to/titration/server/server.ts"]
```

**Cursor** (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "titration": { "command": "npx", "args": ["tsx", "/absolute/path/to/titration/server/server.ts"] }
  }
}
```

The server reads `.env` from the clone itself, so no secrets go into client config.
Restart your agent after adding the server or changing its environment, so it starts a fresh MCP
process. For normal use, omit `project` and leave `TITRATION_PROJECT` unset or blank.
See [Automatic repository memory](#automatic-repository-memory) for context requirements and refusals.

### Optional: agent skills

`skills/` contains four skills that walk an agent through the whole flow —
**scout** (find what is worth measuring), **harness** (design and validate the measurement),
**diagnose** (work out which part to change), **improve** (baseline, then improve against it).
See [skills/README.md](skills/README.md).

## Choosing judges

The first time your agent establishes a baseline, it calls `referee_panel_mint` and a small
page opens in your browser (served on `127.0.0.1` only). Pick three judges from three
different vendor families; your agent's own family is greyed out, and so is the vendor of the
model your app calls, when the agent passes it as `sut_model` (a judge may favour its own vendor). The panel is locked to that
baseline, so every later comparison uses the same judges. (Diagnosing a failure with
`classify_failure` is not grading, so that panel may include your agent's own vendor.)

**Pick once for several baselines.** A harness with several labels needs one baseline per label.
Tick **Keep this panel for my next N baselines** under the Confirm button (default 10 baselines
for 8 hours, at most 20 and 24 hours) and the agent reuses that panel in this project without
opening the picker again (`establish_baseline` with `use_standing_panel: true`). Only your
Confirm with the box ticked creates a standing panel. Every reuse still refuses a judge from
your agent's vendor or the tested model's vendor, each frozen baseline records the picker
receipt and the standing panel it came from, and `referee_panel_revoke` ends it at once.
When it expires or runs out, the agent opens the picker again. Applying this needs
`npm run migrate` (it adds `db/002_referee_standing_panel.sql`).

| Door | Cost | Notes |
| --- | --- | --- |
| `claude` CLI | your Claude subscription | verified |
| `codex` CLI | your ChatGPT subscription | verified |
| `grok` CLI | your Grok subscription | built; unverified — help wanted |
| OpenRouter | pay per token | 12 curated models across 9 vendor families |

Edit `judges-roster.json` to change the pool. To add an OpenRouter model, first record its proof
calls with `npx tsx scripts/record-openrouter-fixtures.ts <slug>` (a fraction of a cent). For unattended runs or CI, set
`TITRATION_JUDGES` in `.env` to a comma-separated list of roster ids, or to `auto` to let
Titration pick three families you have access to (subscription CLIs first, never the Player's
family).

**What grading costs:** each judged output is one call per judge. A 20-output baseline with a
three-judge panel is 60 judge calls — free on subscription CLIs (within their usage limits),
and billed per token on OpenRouter models.

## Tools

| Area | Tools |
| --- | --- |
| Memory | `card_search`, `card_get`, `card_create`, `card_relate`, `card_distill`, `run_capture`, `propose_cards`, `edge_propose` |
| Measurement design | `harness_design`, `harness_validate`, `corpus_audit` |
| Grading | `referee_panel_mint`, `referee_panel_status`, `referee_panel_revoke`, `establish_baseline`, `verify`, `classify_failure`, `job_status` |
| Improvement loop | `goal_titrate`, `goal_titrate_step` |

### Optional safeguards on a baseline

All of these are off unless you ask for them on `establish_baseline`. Each one is frozen with
the baseline and applied on every later `verify`. They need migration `003` (`npm run migrate`).

| Argument | What it does |
| --- | --- |
| `held_out_share` | Titration picks a share of the cases (per group, never by score) and returns their ids. Your agent still captures them but doesn't read their outputs or grades. `verify` reports that slice separately, and a gain that doesn't show there comes back `inconclusive` (`held-out-flat`). Needs an `id` on every row and the whole slice in every capture; gates once the slice has 10 gradeable rows. |
| `corpus_selection` | Say how the cases were chosen. Cases picked because they failed fail less often on a fresh run, so `failure_selected` requires at least two labelled re-captures of the unchanged system. The amount the unchanged system moves between them is stored, and a later gain has to be larger. |
| `fingerprint` | A `{name: value}` map of what must stay identical between captures: capture-script hash, corpus hash, lockfile hash. Pass it again on every `verify`. A changed or missing value turns a pass into `inconclusive` (`capture-drift`). |
| `hard_checks` | Checks a program can decide (`json_valid`, `contains`, `matches`, `equals_expected`, and their negations) run before the judges. A row that fails one is a failure with no judge call. With `decides: "both"`, a row that satisfies all of them passes with no judge call. The expected answers are taken from the baseline rows and frozen. Titration reads only the row you sent; it never runs your code. |
| `objective: "cost"` | For a system that already works and should get cheaper. Put a `cost` on every row (any one unit). `verify` passes when the cost fell by more than 5% and more than its own run-to-run spread, with the failure rate held. `goal_titrate` then converges on the saving. |

`corpus_audit` is a separate, earlier step: it reads each case against your goal and rubric and
flags the ones that are ambiguous, have a doubtful expected answer, cannot fail, or let a
trivial reply pass. One model reads the cases, so treat a flag as a reason to look.

### Automatic repository memory

For the 15 stateful tools above (all except `classify_failure`, `harness_design`,
`propose_cards`, and `harness_validate`), standard stdio automatically selects repository memory.
**Omit `project` and leave `TITRATION_PROJECT` unset or blank.** No tenant name needs to be computed.

The MCP client must supply local repository roots. Valid file URIs and unambiguous raw absolute
local paths use the same normalization and strict validation; Windows paths with spaces are
supported. Supplied roots always win over the server's launch directory. Failed lookup, empty,
malformed/relative/nonlocal roots, or roots resolving to different repositories refuse rather than
guess a first root or use `default`.

**Clients without roots support** (observed: Codex CLI 0.160) start the server in the project they
opened. Only when a client advertises **no** roots capability, the server uses that launch directory
instead, with the same identity rules. It refuses if the launch directory is not inside a Git
repository, or is inside the Titration clone the server runs from (a launch there says nothing about
your project). Multiple roots are accepted only when they resolve to the same identity.
Git must be available to the server, and the supplied roots must resolve to usable Git metadata.

Identity uses current Git evidence: **origin wins**, otherwise the sole remote; verified local
remote links are followed, and a repository with no remote uses its canonical Git common directory.
Branches, worktrees, subdirectories and clones share memory in the same database when they resolve
to equal current anchors. On **github.com and gitlab.com only**, HTTPS, SSH and SCP-style remotes
(for example `https://github.com/team/repo.git`, `ssh://git@github.com/team/repo.git` and
`git@github.com:team/repo.git`) share an anchor, with an optional `.git` suffix. SSH forms require
an explicit `git` user for this equivalence. Elsewhere, transport/address form, SSH user and the
exact path including `.git` remain distinct: an absolute SSH path is not a home-relative SCP path.
Equivalent self-hosted addresses may therefore select separate memory; identical addresses still
share. Git's explicit `insteadOf` configuration is applied by `remote get-url` before identity is
derived. Unsupported or ambiguous forms, including explicit ports and SSH passwords, refuse
conservatively. Basenames, shared history and a fork's upstream do not
establish equivalence; unknown host aliases are not guessed. Changing or losing an anchor can
select different memory or refuse: continuity is not guaranteed, and old data is untouched.

For these 14 automatic tools, caller `project` and nonblank `TITRATION_PROJECT` are **independent matching assertions**, not
overrides. Both must match the derived scope after trimming; invalid or conflicting values,
including `default` and `__base__`, refuse. Old instructions that pass arbitrary project names
cannot redirect automatic calls. Remove obsolete naming arguments/settings, restart after changing
server configuration, and ensure the client supplies correct roots. Context/lookup/identity errors
use `REPOSITORY_CONTEXT_*`, `REPOSITORY_LOOKUP_*` or `REPOSITORY_IDENTITY_UNRESOLVED`;
assertion errors use `REPOSITORY_PROJECT_INVALID` or `REPOSITORY_PROJECT_CONFLICT`.
Refusals precede request-specific work, not the existing startup job sweep.

Keep the same repository context throughout picker mint/status, baseline, verification, job polling
(including timeout recovery), and every loop call. Ticket, baseline and job IDs do not route to
another repository. Later calls rediscover context; a roots change invalidates unfinished discovery,
not an already captured call, job or baseline. The read-only base overlay remains available to
repository reads; base writes remain refused.

**Evidence boundary:** native context observation is limited to Cursor **3.17.19 on Windows**, with
global configuration supplying raw absolute local roots. SDK **1.30.1** transport checks replay that
shape and separately simulate local/global connections and lifecycle cases. A shipped-stdio/real
Postgres check with synthetic Git metadata verified omitted-scope card/run persistence, same-repo
visibility and unrelated-repo exclusion. Claude Code (headless, Windows) was observed supplying roots;
Codex CLI 0.160 advertises none and was observed launching servers in the opened project directory.
These are not native certification of every client or setup.

### Advisory context and legacy data

In standard stdio the three advisory tools also use the current repository's memory automatically:
`classify_failure` reads its ledger, `propose_cards` checks neighbor cards for duplicates (supplied
`existing_cards` are always kept), and `harness_design` draws on its precedent. Omit `project`.
Unlike the 14 stateful tools, they **fail open**: if repository context cannot be discovered, the call
still runs, without private context. A supplied `project` or nonblank `TITRATION_PROJECT` is a
matching assertion here too; a mismatch refuses, and when discovery fails a supplied name is dropped,
so it never reads another repository's memory. `ledger: false` skips the ledger and discovery.
`harness_validate` and `corpus_audit` are stateless and take no project. Advisory context never changes a verdict.

Legacy integrations using `createMcpServer` **without** a repository resolver retain their old
selection: a valid nonblank explicit `project` wins after trimming; otherwise omitted/null/blank
input uses nonblank configured `TITRATION_PROJECT`; without either, `PROJECT_REQUIRED` refuses.
Invalid explicit input never falls back. Invalid configuration is checked only when needed
(`Invalid TITRATION_PROJECT:`), so a valid explicit project bypasses it in this legacy mode only.
Names are 1–63 lowercase letters/digits/underscores/hyphens, with a letter/digit first. Legacy
explicit `default` can access old named data; explicit `__base__` reads are allowed, but base writes
and configuring it as fallback are refused. The standalone `query/card-search.ts` CLI separately
retains `TITRATION_TENANT` and its `default` fallback, not `TITRATION_PROJECT`.

These are separate access paths, not a manual-mode flag on standard stdio. Passing `default` to an
automatic call cannot switch modes. Nothing is migrated, reassigned or redistributed, including
previously named projects.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). A good first
contribution is a new learning for the base starter pack in `docs/core-learnings/`, or
recording a verified fixture for the `grok` judge door.

## License

[Apache-2.0](LICENSE)
