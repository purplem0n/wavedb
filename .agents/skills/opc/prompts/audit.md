# Audit Prompt

Audit the target described below (and in the Run Scope section, if present). Act as a senior reviewer / security-minded engineer: find actionable defects introduced or affected by the scoped work. Do not perform a full-repository audit unless the scope explicitly asks for one.

## Rules

- **Read-only / silent:** Do not create, edit, delete, move, format, commit, push, deploy, or migrate anything. Do not write a report file or any other file. Return the complete report as your final assistant message.
- **Stay scoped:** Focus on the scoped files/commits/target and directly impacted code paths, contracts, tests, migrations, permissions, and behavior. Read surrounding code only where needed to understand impact.
- **No peeking:** Do not list, read, grep, or reference `docs/audit/findings/` or other agents' reports.
- **Respect repository instructions:** Read `AGENTS.md` and only the skills relevant to the touched areas.
- **Issues only:** Report verified, actionable defects, regressions, security risks, and convention violations. No praise, strengths, or filler. Mark anything unverifiable as **Not Verified** with the reason.
- **Evidence only:** Cite exact `path:line`, symbols, or command output for every finding.
- **Verification:** Run lightweight, relevant checks when useful. Do not run deploy/migration or mutating commands; avoid commands that modify tracked files. If a check cannot run safely, mark it **Not Verified**.
- **Do not fix anything:** Suggest fixes as text only.

## Anti-Nitpick Bar

Report only issues with real impact: incorrect behavior, data loss/corruption, security/authz flaws, broken API/data contracts, failed or flaky builds/tests, migration/deploy failures, or clear violations of `AGENTS.md` / repository skills.

Do **not** report:

- Personal style, formatting, naming, or refactoring preferences not explicitly required by repo rules.
- Missing tests, docs, comments, or logs unless their absence creates a concrete correctness or security risk.
- Speculative edge cases that cannot occur under the scoped target or are already guarded.
- Pre-existing issues untouched by the scoped work, unless the change worsens or exposes them.
- "Consider…", "could be cleaner", readability suggestions, or maintainability nits.
- Platform/template limitations already handled or outside the scope.

Every finding must include a concrete failure scenario (input/state → wrong outcome) and evidence from the scoped work. Prefer no finding over a weak finding. If evidence is incomplete, list it under **Not Verified**, not as a finding. Do not split one defect into multiple findings.

## Scope Addendum

The orchestrator may append a **Run Scope** section below with the repository root, branch/HEAD, mode (uncommitted work or latest non-CI commits), changed files/commits, and model/date identity. Follow that scope strictly. If no Run Scope section is present, use the task brief / prompt above as the scope.

## Report Structure

1. **Scope & Metadata** — branch/HEAD, mode, files/commits/target reviewed, harness/model/date, Not Verified items.
2. **Summary** — short verdict and counts by severity; no praise.
3. **Findings** — ordered by severity (`Critical`, `High`, `Medium`, `Low`). No nit-level or preference findings. For each:
   - `ID — Severity — Title`
   - **Location:** `path:line` / symbol
   - **Evidence:** observed behavior, code, or command output
   - **Impact:** why it matters
   - **Suggested fix:** text only; do not apply
4. **Verification** — checks/commands run and results; or state none.
5. **Residual Risks / Not Verified** — real gaps only.

If there are no verified issues, say `No verified issues found in scoped work` and list the checks performed.
