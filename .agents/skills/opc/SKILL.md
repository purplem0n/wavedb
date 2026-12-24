---
name: opc
description: >-
  Universal OpenCode orchestrator for any prompt or work type. Works as a
  single agent/model, a parallel swarm on one model, or a parallel swarm across
  many models. Can audit read-only, write/edit code, run serial loops over
  tickets or work items, file/update issues in any tracker, or handle any other
  prompt, optionally combining /other-skills. Default worker model is the
  user's most-used model from `opencode stats --all --models --cost`. Use when
  the user invokes /opc with a prompt.
---

# `/opc` — Universal OpenCode Orchestrator

`/opc <prompt> [/other-skill ...]` is the single entry point for any type of
work: audits, edits/implementation, issue filing, serial loops over tickets or
items, and arbitrary prompts. You (the calling agent) are the **orchestrator**.
You decide the mode, load any referenced skills, and either work directly or
drive worker sessions with the runner script.

Examples:

```text
/opc audit the uncommitted changes
/opc audit latest commits with swarm on one model
/opc fix the login timeout bug /state-management
/opc swarm multi-model review this design doc
/opc swarm multi-model with 5 models for 5 agents audit latest commits
/opc fix all open tickets from /trive-issue-tracker, use muse ember
/opc file issues for the bugs we just found in the in-house tracker
```

## 0. Parse the request

1. **Prompt** — everything after `/opc`, minus `/other-skill` tokens you
   resolve below.
2. **Referenced skills** — any token like `/state-management`,
   `/trive-issue-tracker`, `/gh-cli`, `/issue`, `/ui-terminology`. A leading
   `/` naming a registered skill is **not** a filesystem path and not a shell
   command:
   - Match it to an available skill ID (exact, case-sensitive). Load it with
     the `skill` tool (or `@skill-id` mention) and honor its instructions for
     the whole run.
   - For worker sessions, tell the worker to load/read that skill too (mention
     `@skill-id` in the brief, or give its `.agents/skills/<id>/SKILL.md` path
     if the worker may not see the skill list).
   - If a `/token` is not a skill ID (e.g. a path or command), leave it in the
     prompt text unchanged.
3. **Intent** — classify into one or more capabilities:
   - **Audit / review** → read-only analysis/report (no file writes).
   - **Implement / fix / edit** → write allowed in the repo.
   - **Loop** → repeatedly process work items (tickets, issues, findings, files).
   - **File issues** → create/update issues through a tracker adapter.
   - **Other / generic** → answer questions, research, explain, run checks,
     write a document, or anything else. Use write access unless the request
     is read-only.
4. **Execution mode** — explicit human instruction wins; otherwise default to
   **single**:
   - "single", no mode words → `single` (one agent, one model).
   - "swarm", "parallel", "several agents" + same model → `swarm-one`.
   - "swarm multi-model", "different models", "all cheap models" → `swarm-multi`.
   - **Agent counts are dynamic, but budget-capped.** Parse any numeric
     instruction ("15 models for 15 agents", "15 agents", "use 5 reviewers").
     `swarm-one` uses `--count N` for N sessions on the one model (budget
     enforced on that model). `swarm-multi` uses one agent per model: pass N
     distinct `--model` specs, or `--count N` to auto-select up to N distinct
     **Price Contract qualifying** models from the live catalog (promos
     included, currently 12 qualify). The runner never falls back to
     over-budget models: if fewer than N budget-eligible models exist, it
     gracefully clamps to the available count and runs that smaller swarm
     (e.g. "20 models" with 12 available runs 12) and logs `[budget]`. Only pass
     `--allow-over-budget` when the human explicitly says to ignore/override
     the budget. `maxModels` caps the default cheap-tier set; explicit
     `--model` lists can exceed `maxModels` only if every named model fits the
     Price Contract (or `--allow-over-budget` is set).
5. **Model** — explicit model in the prompt wins ("use muse ember",
   "deepseek flash", `providerID/modelID#variant`). Otherwise default to
   **auto** = the user's most-used model from
   `opencode stats --all --models --cost` (resolved by the script; latest live
   catalog validation). "cheap"/"cheapest" uses the Price Contract below.
6. **Access** — audit/review/report-only → `read-only`; work that may modify
   repo files → `write`. When in doubt, ask before writing (or stay read-only).

State the parsed intent, mode, model(s), access, and referenced skills before
starting a non-trivial run so the user can catch a wrong parse early.

## 1. Runner script

Use the unified runner for any spawned worker session (single, swarm, loop
worker, audit). Do not hand-roll HTTP calls it covers.

```bash
node .agents/skills/opc/scripts/opc.mjs --help
node .agents/skills/opc/scripts/opc.mjs --list-models
```

Key options:

| Option | Purpose |
| --- | --- |
| `--mode single\|swarm-one\|swarm-multi` | Execution shape (default `single`). |
| `--model <spec>` | Repeatable. Loose name, exact ref, `auto` (most-used default), `cheap`. Must fit the Price Contract unless `--allow-over-budget` is set. |
| `--count <N>` | `swarm-one`: N sessions on the one model (default 3). `swarm-multi` without `--model`: auto-select up to N distinct budget-qualifying models (1 agent each); if fewer than N qualify, clamp to the available count and log the fallback. |
| `--allow-over-budget` | Off by default. Explicitly opt in to models above the Price Contract ceilings (prints `[OVER BUDGET ALLOWED]` per pick). Only use when the human explicitly overrides the budget. |
| `--access read-only\|write` | `read-only` denies edit (default); `write` allows edit inside repo. |
| `--prompt` / `--prompt-file` / `--template` | Exactly one prompt source. Templates live in `prompts/` (`work.md`, `audit.md`). |
| `--task` / `--task-file` | Brief text appended under `## Task Brief` for templates. |
| `--session <ses_...>` | Resume/reprompt one existing session (single mode; ignores `--model`). |
| `--scope auto\|uncommitted\|commits\|none` | Append a Run Scope section (git scope; audit default is `auto`). |
| `--agent <name>` | New-session agent (default `build`). |
| `--dry-run [--print-prompt]` | Preview plan/models/prompt without creating sessions. |
| `--timeout-minutes <N>` | Per-run wait timeout; `0` waits forever. |

Rules the script enforces:

- `read-only` sessions deny `edit`, `subagent`, `question`, and `.env` reads;
  `write` sessions allow `edit` only inside the repo and still deny subagents,
  questions, and `.env` reads.
- Sessions are created and prompted in parallel (swarm) or one at a time
  (single). Waiting polls `GET /api/session/active` (never the CLI-timeout-prone
  `/wait` endpoint).
- Reports print to stdout between `===== OPC REPORT: <label> (<sessionID>) =====`
  markers; the script never commits, pushes, edits trackers, or writes files.
- Exit codes: `0` all reports collected or partial swarm success (failed
  workers reported, successful reports still printed), `1` no session produced
  a report, `2` no report and one or more sessions timed out still running
  server-side.

Model selection defaults:

- **Default = most-used** from `opencode stats --all --models --cost --json`
  (ranked by total tokens, then steps), validated against the live
  `GET /api/model` catalog. The stats variant `default` maps to the provider
  default.
- **Budget is a hard cap everywhere.** Every auto/cheap/swarm pick and every
  explicitly named model must satisfy the Price Contract below (provider, type,
  input/output/cache ceilings, promo exclusion). There is no silent fallback to
  expensive models. Over-budget requests fail with the exact violation and the
  eligible model count. Only `--allow-over-budget` (explicit human override)
  permits exceeding the ceilings, and those picks are flagged in the plan.
- **`swarm-multi` with no named models and no `--count`** fans out across the
  cheap price tier (up to `maxModels`, promos included) from the Price Contract.
  **With `--count N`** it auto-selects up to N distinct budget-qualifying models
  and runs one agent each; if fewer than N qualify it clamps to the available
  count and runs that smaller swarm (logging `[budget]`), never going over
  budget. Name models (`--model a --model b ...`) for an exact multi-model set;
  every named model must fit the budget (or `--allow-over-budget`).
- **Graceful worker failures:** if one model/session fails (creation/prompt
  error, model/provider error, idle with no report, or timeout), the runner
  marks that worker `FAILED`/`TIMEOUT` with its session ID and error, keeps
  waiting for and collecting every other worker, prints all successful reports,
  and exits `0` on partial success (exit `1`/`2` only when zero workers produced
  a report). The orchestrator must treat this as a partial result: report the
  failed worker(s) explicitly, still use the successful reports, and continue
  the task/loop instead of aborting. Never fabricate a failed worker's report.
- **`auto`** (most-used default) also respects the budget: if the top stats
  model is over budget, it skips to the next most-used qualifying model; if
  none qualify, it errors unless `--allow-over-budget`.
- **`cheap`** picks the cheapest qualifying live model(s).
- `--list-models` shows the ranked most-used stats and cheap candidates;
  `--dry-run` shows the actual picks and any budget violations before any
  session starts. Always dry-run a swarm to verify the budget.

## 2. Capability: Audit / review (read-only)

Use when asked to audit, review, inspect, or report on changes, commits, a
branch, a file set, or any target. Never modify files, commit, or fix findings
as part of the audit — report only.

1. Choose mode: default single; if the user says swarm/parallel, use
   `swarm-one` (same model) or `swarm-multi` (different models).
2. Preset `--access read-only`. If the target is "uncommitted work" or "recent
   commits" (or unspecified repo changes), pass `--scope auto` (it picks
   uncommitted work first, else the latest consecutive non-CI commits, ignoring
   CI/bot commits). For an explicit target, put it in the task brief and use
   `--scope none`.
3. Use `--template .agents/skills/opc/prompts/audit.md --task-file <brief>`.
4. Dry-run first (`--dry-run --print-prompt`), then run.
5. Relay the summary and every report from stdout; confirm no files were
   created/modified. Do not fix findings or commit. If a session failed, report
   its session ID/error; never fabricate a missing report.

Audits use the **Anti-Nitpick Bar** in `prompts/audit.md`: concrete failure
scenarios and evidence only; no style/refactoring/missing-test nits or
pre-existing unrelated issues; prefer no finding over a weak one.

## 3. Capability: Generic work / writes & edits

Use for implementation, fixes, refactors, docs, config, content, scripts, or
any other change request.

- **Default single agent / single model.** For small or conversation-dependent
  requests, you may handle them directly in the current session. When a model
  is named, when offloading is useful, or when running a loop/swarm, use the
  runner with `--mode single` (or `swarm-*`) and `--access write`; unspecified
  models resolve to the most-used default.
- Write a brief containing the task, acceptance criteria, referenced skills,
  and any user constraints. Use
  `--template .agents/skills/opc/prompts/work.md --task-file <brief>`.
- The worker prompt requires: read `AGENTS.md` + relevant skills, implement the
  actual request, verify with real commands, minimal diff, no commit/push/
  tracker/prod-deploy unless the brief explicitly asks.
- Validate the worker's report yourself (never trust the claim):
  1. `git status` / `git diff HEAD` scope maps to the request; no unrelated edits.
  2. Acceptance criteria walked one by one against the diff.
  3. Re-run relevant tests/lint/build/repro where cheap; repo rules honored.
  4. Only then finish (commit locally if the user asked; never push unless
     explicitly told; file issues only if asked).
- **Swarm with write access** can conflict on the same repo. Only use
  `swarm-one`/`swarm-multi` with `write` when tasks are partitioned (use
  `{{worker_index}}` / `{{worker_count}}` / `{{model}}` placeholders in the
  prompt) or when the user explicitly wants parallel independent edits.
  Swarms are best for read-only analysis, review, and planning.

## 4. Capability: Loops (serial, any work items)

Use when asked to work through a list of items (tickets, issues, findings,
files, checklist entries) one by one, e.g. "fix all open tickets". The loop is
**strictly serial**: at most one item/worker session active at a time. Never
start work on another item while the current one is unresolved.

### 4.1 Preflight (once)

1. Confirm repo root, branch, and clean worktree (`git status --porcelain`). If
   there are pre-existing changes: stop and tell the user — never build on,
   commit, stash, or revert work you did not make in this loop. (The loop's own
   item changes are the only ones the orchestrator commits.)
2. Resolve the model (`--list-models`, `--dry-run` on the first brief). Default
   auto = most-used model from stats.
3. Resolve the tracker/item adapter (see **Filing/updating issues** below) and
   list open items.

### 4.2 Discover and order the queue

Normalize every item to
`{ source, id, title, body, url, status, priority/severity, labels, createdAt, deps }`.
Eligible = open/in-progress, not blocked/duplicate/needs-info, dependencies done.
Ineligible items are listed as skipped with a reason and never get a worker.

Default order (user-specified order always wins): blockers/highest severity
first (then oldest); dependencies before dependents; quick wins before epics
when priorities tie; oldest `createdAt` then id as stable tie-break. Print the
ordered queue with ranking reasons, then work top-down.

### 4.3 Per item

1. Write the item brief to a temp file **outside the repo** (session temp dir):
   source, id, title, URL, full body, acceptance criteria as you understand
   them, ordering reason, user constraints, and referenced skills.
2. Dry-run the worker:
   `--mode single --access write --template .../prompts/work.md --task-file <brief> --dry-run --print-prompt`
   (omit `--model` for auto unless the user named one).
3. Announce the item starting (id + title + model) — the loop heartbeat.
4. Run the worker:
   `--mode single --access write --template .../prompts/work.md --task-file <brief> --title "[opc loop] <source>#<id> <title>"`
   - Exit `0` → validate (if partial/timed-out workers were reported, note them
     and continue normally with successful output).
   - Exit `1` → worker failed/no report. If the worktree is still clean (no
     changes from this item), record this item as failed with its session
     ID/error, report it, and continue to the next item instead of aborting the
     whole loop. If changes exist, stop and report the dirty state.
   - Exit `2` → timeout, session still running server-side. Wait/recheck or
     resume the same session once settled; never spawn a replacement. If it
     cannot be settled and the tree is clean, mark the item failed and continue.
   - Never do other items' work while waiting.
5. **Validate** (orchestrator, not the worker's word): diff scope maps to this
   item; walk acceptance criteria (met/unmet/not-verifiable); re-run relevant
   checks cheaply; repo rules/`AGENTS.md`/skills respected. Classify gaps as
   blocking vs non-blocking under the Anti-Nitpick Bar.
6. **Reprompt at most twice** for blocking gaps only, reusing the **same
   session** (`--session <ses_...> --prompt-file <reprompt.md>`). Name only the
   blocking gap (unmet criterion, failing command/output, out-of-scope file)
   plus "fix only these; do not revisit anything else". Re-validate the full
   diff after each reprompt.
7. **Finish only when validation passes:**
   - **Commit locally (orchestrator only; never push):** stage only this item's
     files; follow repo commit convention; include the item ref when available
     (e.g. `fix: <what> (github#42)`). No push unless the user explicitly
     overrides this in the invocation.
   - **Mark completed in the tracker** through the chosen adapter (include the
     commit hash first where supported). Only after the commit exists. If no
     usable API/CLI/MCP or auth fails: say so plainly, leave it open, report
     "close manually", and continue — never fabricate a close.
   - Announce item id, commit hash, tracker state, next item; re-list/re-rank
     between items (never mid-item).
8. **Stop conditions** (stop the loop; do not improvise past them): reprompt
   budget exhausted (leave diff uncommitted; report item, session id,
   validation failures, diff summary); worker errored/timed out irrecoverably
   *with* uncommitted/ambiguous changes; item blocked/needs-info mid-flight
   with unwanted changes (ask rather than reverting silently); pre-existing
   dirty tree or commit/close failure beyond auth. A clean-tree worker failure
   is recorded as a failed item and the loop continues; skipped-before-start
   items are free skips.

### 4.4 Anti-Nitpick Bar (binds worker, orchestrator, reprompts)

Reprompt only for blocking defects: unmet/contradicted acceptance criterion;
repro still fails or a relevant test/build/lint fails *because of this diff*;
data-loss/security/authz or API/data-contract regression; out-of-scope/
destructive/unrelated changes; concrete violation of `AGENTS.md`/skill rules.
Never reprompt for style/formatting/naming/refactoring preferences, missing
tests/docs unless a concrete correctness/security risk, speculative edge cases,
pre-existing failures untouched by the diff, or "consider…/while you're in
there" work. When in doubt, accept and note the nit in your report.

## 5. Capability: Filing / updating issues (any tracker)

Use only when the user explicitly asks to file, log, create, or update issues.
Never file issues proactively during coding/debugging/review/audit/refactoring.
See [`references/trackers.md`](references/trackers.md) for the full adapter
guide, dedupe workflow, and the Trive in-house tracker example.

Adapter discovery order: named project skill → available MCP tools → CLI on
PATH (`--help` first, prefer `--json`) → documented REST/API with credentials
already in the environment. Never guess endpoints/ids/flags and never print or
store tokens. Extract distinct issues, check for duplicates first, draft with
summary/repro/expected-vs-actual/severity, create/update through the adapter,
and report a concise table (id/shortName, returned id, severity/status, link)
plus any skipped duplicates. Never delete/close/mark completed without an
explicit request.

## 6. Capability: Any other prompt

For questions, research, explanations, planning, running checks, writing docs,
or anything else:

- Resolve referenced `/other-skills` and load their instructions.
- Pick access: read-only for analysis/reporting, write if creating/modifying
  files is requested.
- Use `--mode single` via the runner when offloading is useful or a model is
  named; otherwise answer/handle directly in the current session for small or
  context-dependent asks.
- For broader work, use swarms as the user requests: `swarm-one` for N
  independent takes/angles on the same model; `swarm-multi` for diverse models.
  Use prompt placeholders to differentiate workers/products when needed.
- Preserve the same safety rails: no prod deploy/migration, no pushing, no
  secrets exposure, no tracker mutation unless explicit, and respect `AGENTS.md`.

## 7. Advanced OpenCode control (HTTP/SSE)

The runner covers session create/prompt/poll/message for normal orchestration.
When you need streaming SSE events, steering/interrupting, permission/form
replies, model/effort switching, or plugin RPC, follow
[`references/http-sse.md`](references/http-sse.md). Key rules: never print auth
tokens, discover models/agents at the target location, subscribe to
`/api/event` before prompting, treat prompts as queued not completed, resync
from session state on stream drop (no replay), and avoid the blocking `/wait`
endpoint via `opencode api` (360s CLI timeout while sessions keep running).

## 8. Completion checklist

1. Parsed intent/mode/model/access/referenced skills; stated them before a
   non-trivial run; dry-ran before launching sessions where practical.
2. Correct mode/access: audits stayed read-only and wrote no files; write runs
   modified only intended files; swarms were only used as requested; every
   worker model fit the Price Contract (or the human explicitly authorized
   `--allow-over-budget`).
3. Referenced `/other-skills` were loaded and honored by orchestrator/workers.
4. Worker claims were validated against the diff and re-run checks; blocking
   gaps reprompted in the same session within budget; only blocking gaps.
5. Loops: clean preflight, one item at a time, only item files committed
   locally (never pushed unless explicitly allowed), tracker closed via its
   adapter or reported "close manually".
6. Issues filed/updated only when explicitly asked, deduped, and reported.
7. Final report to the user includes what ran, models/session IDs, per-item/
   per-worker outcomes, commits/tracker states, and anything left open,
   uncommitted, failed, or timed out. Never claim a commit/close/push happened
   when it did not.

## Price Contract

The runner parses the first `json` block under this heading as the hard model
budget: it applies to `cheap`/`auto`/default `swarm-multi`, `swarm-multi
--count N`, and explicit `--model` specs. Edit ceilings here to change the
budget — do not duplicate them in the script.

```json
{
  "providerID": "opencode-go",
  "type": "chat",
  "maxInputPerMillionTokensUSD": 0.15,
  "maxOutputPerMillionTokensUSD": 0.6,
  "maxCacheReadPerMillionTokensUSD": 0.03,
  "maxModels": 12,
  "excludePromoIds": false
}
```

Selection rules: fetch live catalog from
`GET /api/model?location[directory]=<repo>` via `opencode api`; keep
`providerID` matching, `type` matching (`chat`), `enabled !== false`,
`status !== deprecated`, and base-tier `input <= maxInput`, `output <= maxOutput`,
`cache.read <= maxCacheRead` (missing cache read treated as 0; higher
context-tier pricing does not disqualify). Promo `free`/`contributor` ids are
**included by default** (`excludePromoIds: false`); set it to `true` to exclude
them. Sort by input, output, cacheRead, then id; select up to `maxModels` for
the default cheap-tier set and `swarm-multi --count N` (explicit `--model` lists
can exceed `maxModels` only when every model fits the ceilings or
`--allow-over-budget` is set). `swarm-multi --count N` clamps to the number of
budget-qualifying models available: e.g. "20 models" with 12 qualifying runs a
12-model swarm and logs the fallback; it never falls back to expensive models.
Only abort if zero models qualify.

## Dependencies

- `opencode` CLI on PATH connected to its configured service (`opencode api`
  handles discovery/auth; tokens never printed), `git`, and Node 18+ (built-in
  modules only; no npm packages).
- Skill files: `prompts/audit.md`, `prompts/work.md`,
  `references/http-sse.md`, `references/trackers.md`, `scripts/opc.mjs`.
