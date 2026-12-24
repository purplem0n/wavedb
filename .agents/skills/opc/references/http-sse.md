
# OpenCode HTTP + SSE Orchestration

Project-agnostic guide for controlling OpenCode from an external process. No OpenCode plugin is required for session control, streaming, model selection, or effort selection.

## Mental Model

- The **HTTP API is the protocol**. Any HTTP client (plain `fetch`, `curl`, Python, Go, etc.) can drive it.
- `@opencode/client` is an optional generated TypeScript HTTP client with typed async-iterable streams and service discovery/auth helpers.
- `@opencode/sdk` is only for embedding the OpenCode server **in-process** in a JS/TS app with no HTTP listener.
- A **plugin is optional**. Add one only for server-side custom logic: hooks/transforms, custom tools/agents/commands, or custom RPC methods/events.
- `GET /api/event` is an SSE stream of live events. Treat it as volatile live telemetry, not a replayable log.
- A session owns its selected `agent` and `model` (`providerID`, `id`, optional `variant`). `variant` is the reasoning/effort-level selector.
- Prompting is asynchronous: the HTTP call returns when the message is queued, not when the agent finishes. Completion is observed via events or a wait call, then messages are read separately.

Target the OpenCode V2 API. Machine-readable contract: <https://opencode.ai/docs/openapi.json>. Docs: <https://opencode.ai/docs/build/api>, <https://opencode.ai/docs/build/client>, <https://opencode.ai/docs/build/plugins/server>, <https://opencode.ai/docs/build/plugins/rpc>. Prefer these docs and the live OpenAPI schema over reading OpenCode source.

## 0. Connect and Discover

Use whatever server/endpoint and auth your environment provides. Prefer the service-aware paths rather than guessing ports or headers.

```bash
opencode service status                 # endpoint of the background service, if registered
opencode api get /api/info              # handles discovery + auth for the CLI wrapper
```

`opencode api <operation or method path>` accepts either an OpenAPI operation ID or `<method> <path>`:

```bash
opencode api get /api/model
opencode api post /api/session --data '{"location":{"directory":"/abs/project"}}'
```

For raw HTTP in TS/JS, get the endpoint and auth headers from the client service helpers:

```ts
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"

const endpoint = await Service.ensure()
const client = OpenCode.make({
  baseUrl: endpoint.url,
  headers: Service.headers(endpoint),
})
```

- If connecting to an already running server, use its base URL and auth headers. Event subscriptions use the base client's headers.
- Never print, paste, or log auth tokens.
- If auth fails, stop and surface the failure; do not loop retries.

## 1. Discover Models, Variants, and Agents

Always discover available models and effort variants at the target location; never hardcode model IDs or variant names.

```http
GET /api/model?location[directory]=/abs/project
```

Response: `{ location, data: Model.Info[] }`. Relevant `Model.Info` fields include `providerID`, `id`, `modelID`, `name`, `enabled`, `status`, `capabilities`, `limit`, `cost`, `variants: [{ id, ... }]`, and optional `experimental.defaultVariant`.

- `variant` is the effort/reasoning setting. Read valid IDs from the selected model's `variants`; they are provider/model-specific.
- Check `enabled` and capability fields (for example whether tools are supported) before using a model.
- Models/agents are location-scoped. Omit `location[directory]` only when you intend the server's default working directory.

Agents:

```http
GET /api/agent?location[directory]=/abs/project
```

Response: `{ location, data: Agent.Info[] }`.

**Model reference (`Model.Ref`):**

```json
{
  "providerID": "anthropic",
  "id": "claude-sonnet-5-5",
  "variant": "high"
}
```

`variant` is optional. If omitted, the model/provider default applies.

## 2. Create and Configure a Session

```http
POST /api/session
Content-Type: application/json

{
  "title": "External task",
  "location": { "directory": "/abs/project" },
  "agent": "build",
  "model": {
    "providerID": "anthropic",
    "id": "claude-sonnet-5-5",
    "variant": "high"
  },
  "metadata": { "orchestrator": "my-tool" },
  "permissions": [
    { "action": "edit", "resource": "/abs/project/**", "effect": "allow" }
  ]
}
```

- Returns `{ "data": Session.Info }`; `data.id` is the session ID (`ses...`).
- `id` may be supplied by the caller for idempotent creation.
- `parentID` creates a linked child session at the parent's location.
- `metadata` is opaque to OpenCode (stored, not shown to the model).
- `permissions` is applied on top of the agent's rules; child sessions inherit unless overridden.

### Change model or effort mid-session

```http
POST /api/session/{sessionID}/model
Content-Type: application/json

{
  "model": {
    "providerID": "anthropic",
    "id": "claude-sonnet-5-5",
    "variant": "medium"
  }
}
```

- Returns `204 No Content`.
- Applies from the session's **next model call** onward.
- Switching model/effort is session-scoped. `POST .../prompt` does **not** accept a per-request model or variant.
- For different model/effort per concurrent task, use separate sessions (or switch sequentially before each prompt).

Switch agent the same way:

```http
POST /api/session/{sessionID}/agent
Content-Type: application/json

{ "agent": "build" }
```

Other useful session routes:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/session/{sessionID}` | Fetch session state (`Session.Info`) |
| `GET` | `/api/session` | List sessions (cursor paginated; filters include `directory`, `order`, `search`, `archived`, `limit`) |
| `POST` | `/api/session/{sessionID}/fork` | Fork history; body optional `{ "before": "msg_..." }` |
| `DELETE` | `/api/session/{sessionID}` | Delete session and child sessions |

## 3. Prompt, Wait, and Read Results

### Send a prompt

```http
POST /api/session/{sessionID}/prompt
Content-Type: application/json

{
  "id": "msg_optional_idempotency_id",
  "text": "Implement the requested change and report results.",
  "metadata": { "task": "42" },
  "delivery": "steer",
  "resume": true
}
```

Body fields:

- `text` (required): user message.
- `id` (optional): idempotency key. Resending the same ID returns the original item; reusing it in another session or for another kind of item fails with `409`.
- `files`, `agents`, `skills` (optional): prompt attachments, formatted per OpenAPI schemas.
- `metadata` (optional): stored on the message, not sent to the model.
- `delivery`: `"steer"` (default; deliver before the agent's next model call even mid-work) or `"queue"` (deliver after current work finishes).
- `resume`: default `true`; `false` queues the message without starting the agent.

Response: `{ "data": Session.Inbox.User }`. **A `200` here only means the message was queued, not that the work finished.**

### Wait for completion

Preferred: consume `session.execution.*` and/or `session.idle` events from `/api/event` filtered to the `sessionID`.

Fallback for polling-style orchestration:

```http
POST /api/experimental/session/{sessionID}/wait
```

- Returns `204` when the session becomes idle (returns immediately if already idle).
- Experimental endpoint; may change without compatibility guarantees. Do not rely on it as the only completion mechanism.

### Read the reply

```http
GET /api/session/{sessionID}/message?limit=100&order=asc
```

- Response: `{ data: Session.Message.Info[], cursor: { previous, next } }`.
- Follow `cursor.next` / `cursor.previous` with the same query/filter.
- Items still in the inbox are **not** included.
- `GET /api/session/{sessionID}/context` returns active context messages after the last compaction.
- `GET /api/session/{sessionID}/message/{messageID}` fetches one message.

### Interrupt or steer

```http
POST /api/session/{sessionID}/interrupt
```

- Stops the session's agent if running in this server process.
- Optional query `resume=true` continues with pending steer items, compaction, and moves while queued messages keep waiting.
- Response reports whether execution was `interrupted`.
- A `delivery: "steer"` prompt sent while the agent is running injects input before its next model call; `delivery: "queue"` waits.

### Commands

```http
POST /api/session/{sessionID}/command
Content-Type: application/json

{ "name": "security-review", "text": "argument text", "delivery": "steer" }
```

Most commands send a prompt, so this also returns before the agent finishes. Discover commands with `GET /api/command`.

## 4. Stream Events over SSE

### Subscribe

```http
GET /api/event
Accept: text/event-stream
```

Optional server-side filter: repeat `types` query params, for example:

```http
GET /api/event?types=session.text.delta&types=session.tool.called&types=session.execution.succeeded
```

- Without `types`, all events are sent.
- With `types`, the initial `server.connected` event is still sent.
- `types` may include native event names and `rpc.*` plugin event names.
- The stream covers **all server locations**, not just one directory. Filter events by `location` and/or `data.sessionID`.

With `@opencode/client`:

```ts
for await (const event of client.event.subscribe({
  types: ["session.text.delta", "session.tool.called", "session.execution.succeeded"],
})) {
  if (event.type === "session.text.delta") {
    // event.data.sessionID, assistantMessageID, ordinal, delta
  }
}
```

Client subscriptions are lazy: creating the iterable opens nothing; consuming it opens one shared connection per client. Breaking iteration or aborting ends only that iterator; the last subscriber leaving closes the connection.

### Raw SSE wire format

Frames look like:

```text
data: {"id":"evt_...","type":"server.connected","data":{"stream":"..."}}

: heartbeat

data: {"id":"evt_...","created":123,"type":"session.text.delta","location":{"directory":"/abs/project"},"data":{"sessionID":"ses_...","assistantMessageID":"msg_...","ordinal":0,"delta":"Hello"}}

```

- Parse `data:` lines as JSON. Ignore SSE comment/heartbeat lines (`: ...`) and blank frame separators.
- Event envelope: `id`, `type`, `data`; scoped events also carry `location`, and durable events carry `durable: { aggregateID, seq, version }`. `server.connected` has `data.stream`, the stream's ID.
- Locations/directories in events let a multi-tenant or multi-project orchestrator route/filter events.

Minimal raw parser (Node/TS, illustrative):

```ts
const res = await fetch(`${baseUrl}/api/event?types=session.text.delta&types=session.execution.succeeded`, {
  headers: {
    ...authHeaders, // from service discovery; never hardcode or log
    Accept: "text/event-stream",
  },
  signal: abortController.signal,
})
if (!res.ok || !res.body) throw new Error(`event stream failed: ${res.status}`)

const reader = res.body.getReader()
const decoder = new TextDecoder()
let buffer = ""

for (;;) {
  const { value, done } = await reader.read()
  if (done) break
  buffer += decoder.decode(value, { stream: true })
  buffer = buffer.replaceAll("\r\n", "\n")

  let boundary: number
  while ((boundary = buffer.indexOf("\n\n")) >= 0) {
    const frame = buffer.slice(0, boundary)
    buffer = buffer.slice(boundary + 2)
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
    if (!data) continue

    const event = JSON.parse(data)
    // Handle event.type / event.data; do not do slow work inline.
  }
}
```

### Event groups worth knowing

- **Connection:** `server.connected` (includes `data.stream`)
- **Execution lifecycle:** `session.execution.started`, `session.execution.succeeded`, `session.execution.failed`, `session.execution.interrupted`, `session.idle`
- **Steps/tokens:** `session.step.started`, `session.step.first-token`, `session.step.streamed`, `session.step.ended`, `session.step.failed`
- **Assistant output:** `session.text.started`, `session.text.delta` (`data.delta`), `session.text.ended`; `session.reasoning.started`, `session.reasoning.delta`, `session.reasoning.ended`
- **Tools:** `session.tool.input.started`, `session.tool.input.delta`, `session.tool.input.ended`, `session.tool.called`, `session.tool.progress`, `session.tool.success`, `session.tool.failed`, `session.tool.durable`
- **Retries/compaction:** `session.retry.scheduled`, `session.compaction.started`, `session.compaction.delta`, `session.compaction.ended`, `session.compaction.failed`
- **Session state/inbox:** `session.created`, `session.model.selected`, `session.agent.selected`, `session.inbox.enqueued`, `session.inbox.delivered`, `session.inbox.cancelled`, `session.usage.recorded`, `session.message.content.updated`
- **Human-in-the-loop:** `permission.asked`, `permission.replied`, `form.created`, `form.replied`, `form.cancelled`
- **Plugin RPC:** `rpc.<rpcID>.<eventName>`

Event payload details vary by type. Use the OpenAPI `V2Event` union in `/docs/openapi.json` as the schema source rather than guessing field names.

### Reliability rules for orchestrators

- The event stream is **volatile by contract**: a slow consumer can overflow and fail the stream, and events during disconnection are missed.
- No replay and no automatic reconnection. On connect, drop, or reconnect, **resync from session state** (`GET /api/session/{id}`, `/message`, `/context`) and then continue consuming live events.
- Buffer or enqueue events; do not block the SSE reader with slow downstream work.
- Use `event.id` and durable `seq` to deduplicate/resume your own bookkeeping, not to assume server replay.
- Scope events by `location` and `data.sessionID` when multiple sessions or projects share one server.
- `server.connected` is just a connection marker; it is not a completion signal.

## 5. Permissions and Forms (Human-in-the-Loop)

If an agent hits a permission or form request and nobody answers, it can stall. Subscribe to `permission.asked` / `form.created` or poll the session endpoints.

Permissions:

```http
GET /api/session/{sessionID}/permission
```

```http
POST /api/session/{sessionID}/permission/{requestID}/reply
Content-Type: application/json

{ "decision": "once", "message": "optional reason" }
```

- `decision` is one of `"once"`, `"always"`, `"reject"`.
- Returns `204`.

Forms:

```http
GET /api/session/{sessionID}/form
```

```http
POST /api/session/{sessionID}/form/{formID}/reply
Content-Type: application/json

{ "answer": { "...": "matches the form's field schema" } }
```

- Returns `204`.
- Inspect the `Form.Info` / `Form.Answer` schemas in OpenAPI for field shapes. There are also global location-scoped `GET /api/form` and `GET /api/permission/request` routes for pending requests.
- If your orchestrator cannot get human input, reply `reject` or configure permission rules up front rather than leaving requests pending forever.

## 6. When a Plugin Is Actually Needed

Do **not** add a plugin for basic orchestration. Everything above works without one.

Add a plugin when you need:

- Custom server-side **RPC methods/events** (`Rpc.define`, `ctx.rpc.register`) callable over `POST /api/rpc/{rpcID}/{method}` and subscribable via `client.rpc(Contract).events.subscribe(...)` / `.on(...)`.
- Hooks/transforms: prompt admission/rewrite, model request injection, HTTP request/response rewriting, retry policy, tool `execute.before`/`execute.after`, permission `evaluate`, shell command rewriting, provider/model transforms.
- Custom tools, agents, commands, integrations, models, or websearch providers.
- In-server event observation with `ctx.event.subscribe({ types, signal })`.

Plugin RPC notes:

- Contract is shared by exporting it from the package's `./rpc` entry; importing the contract does not register it — the server plugin must be loaded and call `ctx.rpc.register(...)`.
- Generic HTTP call: `POST /api/rpc/{rpcID}/{method}` with `{ "input": ... }` returning `{ "output": ... }`.
- RPC event subscriptions are live-only, receive events across all locations (check `event.location`), and close when the plugin unloads; no replay.
- Plugin hooks/transforms can alter or override requested models/effort (for example `session.hook("experimental.model.resolve", ...)` or model transforms). If a plugin is installed, the effective model/variant may differ from raw provider config; verify via session state/events.

## 7. Orchestrator Checklist

1. Connect using service discovery/auth; never guess or log credentials.
2. Fetch `/api/model` and `/api/agent` for the target `location[directory]`; select model `id` and optional `variant` from the returned catalog.
3. `POST /api/session` with location, agent, model/variant (or switch with `/model`, `/agent` before the next call).
4. Subscribe to `/api/event` **before** prompting so you do not miss early events.
5. `POST /api/session/{id}/prompt`; treat response as queued, not completed.
6. Track `session.execution.*` / `session.idle`; stream `session.text.delta`, tool, and step events for progress; answer permission/form events if applicable.
7. After completion (or failure/interrupt), read `/api/session/{id}/message` (paginated) for final output and usage.
8. On stream drop, re-subscribe and resync session state/messages; deduplicate using event IDs/sequences.
9. Respect `409` idempotency conflicts, experimental endpoint warnings, location scoping, and OpenCode version differences; pin/validate the server version you target.
