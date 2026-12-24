# Tracker Adapters (Generic)

Use this reference whenever a request or loop needs to list/read/create/update/close work items in an issue tracker. Never guess endpoints, ids, or CLI flags.

## Adapter discovery order

Use the first adapter that applies:

1. **A named project skill** the user pointed at (for example `/trive-issue-tracker` or `/issue` / the `gh-cli` skill). Read the skill file for exact list/read/create/close calls and auth.
2. **MCP tools** already available in the orchestrator environment for that tracker (Linear/Jira/etc.). List/read/transition via MCP.
3. **A CLI** on PATH (`gh issue list --state open --json ...`, `linear`, `jira`, …). Always run `--help` first; prefer `--json` output.
4. **REST/API** only when the tracker documents it and credentials are already in the environment. Never print, echo, log, or invent tokens or passwords.

Normalize every work item into:

```
{ source, id, title, body, url, status, priority/severity, labels, createdAt, deps }
```

## Filing issues (explicit request only)

Only create/update/delete issues when the user explicitly asks to file/log/create or update issues. Never file issues proactively during normal coding, debugging, review, audit, or refactoring.

Workflow when asked to file new issues:

1. **Extract distinct issues** from the user's message/context. Do not invent extra issues or split one issue into many unless asked.
2. **Check existing issues first** to avoid duplicates. If the same issue/identifier already exists:
   - if the user is adding another report, update the existing issue instead of duplicating (e.g. increment report count and adjust severity);
   - otherwise mention the existing issue and skip creating a duplicate.
3. **Draft each issue** with summary, where it shows up, steps/repro if known, expected vs actual, and severity.
4. **Create each issue** through the chosen adapter.
5. **Report back** concisely with a table of what was created/updated/skipped (identifier, returned id, severity, link) and any duplicates.

Guardrails:

- Never delete issues, mark them completed, or change existing fields without an explicit request.
- Keep identifiers stable after creation unless asked to rename.
- If auth fails, say so plainly; never fabricate success.
- For GitHub issues, use `gh` (see the `gh-cli` skill) rather than an in-house API.

## Example adapter: Trive in-house Codebase tracker

Only use when the user explicitly asks to file/log/create issues in Trive's in-house tracker. The tracker is the **Codebase** section of `trive-admin`, backed by the shared `codebase_issues` Postgres table through the same Hyperdrive as `trive-server`.

### Endpoint and auth

- Default API base: `https://dev-trive-admin.purplemon.workers.dev`
- Local dev base: `http://localhost:5173`
- Auth header: `Authorization: Bearer $ADMIN_PASSWORD` (or `x-admin-password`)
- Read `ADMIN_PASSWORD` from `trive-admin/.env` (preferred) or the process environment. **Never print, echo, log, commit, or paste the password**, and never put it in a URL.

```bash
set -a
source trive-admin/.env
set +a
API_BASE="${TRIVE_ISSUES_API_URL:-https://dev-trive-admin.purplemon.workers.dev}"
```

### API reference

| Method | Path | Body / notes |
| --- | --- | --- |
| `GET` | `/api/issues` | List issues (default order: agent reports high → low). |
| `POST` | `/api/issues` | Create; `shortName` + `description` required. Returns `201 { issue }`. |
| `GET` | `/api/issues/:id` | Get one issue. |
| `PATCH` | `/api/issues/:id` | Update any provided fields; only send what changes. |
| `PUT` | `/api/issues/:id` | Same behavior as PATCH. |
| `DELETE` | `/api/issues/:id` | Delete an issue. Only when the user explicitly asks. |

Issue fields:

| Field | Rules |
| --- | --- |
| `shortName` | Required, unique, 1–80 chars, single line. Stable kebab-case identifier, e.g. `audio-desync-android`. |
| `description` | Required, 1–4000 chars. Markdown: summary, where it shows up, steps/repro, expected vs actual. |
| `agentReportCount` | Optional integer, 0–1,000,000. Use `1` for a single new report, or the number of reports represented. Defaults to `0`. |
| `avgSeverity` | Optional number, `0`–`5`, rounded to 2 decimals. Defaults to `0`. |
| `completed` | Optional boolean, defaults to `false`. Do not mark completed while filing unless explicitly asked. |

Example:

```bash
curl -sS -X POST "$API_BASE/api/issues" \
  -H "Authorization: Bearer $ADMIN_PASSWORD" \
  -H "Content-Type: application/json" \
  -d '{
    "shortName": "login-session-timeout",
    "description": "## Summary\nSession expires too early after backgrounding the app.\n\n## Expected\nSession should remain valid for 7 days.",
    "agentReportCount": 1,
    "avgSeverity": 3.5
  }'
```

Severity guide (0–5): `5` blocker/crash/data loss; `4` major flow broken; `3` real bug with workaround; `2` minor bug/edge case; `1` cosmetic/typo; `0` unknown/unscored.

`401` = bad/missing `ADMIN_PASSWORD`; `400` = validation `details`; `409` = duplicate `shortName`; `404` = unknown issue id.
