# byo-stack — Design

Satisfies BYO-01 to BYO-11. All new code is additive: `harness/registry/*`, `harness/registry-run.js`, `app/api-stacks.js`, `app/dashboard/stacks.js`, new tests. Legacy files are not edited, apart from presentation hooks in `app/server.js` and `app/dashboard/app.js` (nav link, Run-page picker, receipt lookup fallback).

## 1. Layout

| Path | Role |
|---|---|
| `app/state/stacks.json` | Registry file: presets first, then user stacks. Presets are rewritten from code on every save. |
| `app/state/receipts.json` | Registry-run records (status, error, results, receipt). Separate from `runs.json`, so existing views and totals do not change. |
| `harness/registry/presets.js` | The three built-in presets. |
| `harness/registry/security.js` | URL / host policy: metadata and link-local blocking, DNS-resolved check, secret heuristics. |
| `harness/registry/store.js` | Load/save/validate-shape of `stacks.json`. |
| `harness/registry/template.js` | `{{placeholder}}` substitution, `bind` resolution, JSON-typed results. |
| `harness/registry/connect.js` | Transport: `stdio` or `http` (streamable HTTP, `/sse` fallback), guarded `fetch`, per-call timeout. |
| `harness/registry/verbs.js` | The six verbs: map to tool calls, count tokens, keep `lastRead`. |
| `harness/registry/validate.js` | Registration validation against the server's real tool list. |
| `harness/registry/scenarios.js` | Verb-level scenarios (S1, S4). |
| `harness/registry/receipt.js` | `computeReceiptFor`: the built-in receipt logic, for any set of stacks. |
| `harness/registry-run.js` | Child process for one run: lock, connect, scenario, verify, receipt, write result. |
| `app/api-stacks.js` | The five endpoints. |

## 2. Stack record

```json
{
  "id": "pw-http",
  "name": "Playwright MCP (HTTP)",
  "transport": "http",
  "url": "http://localhost:8931/mcp",
  "headers": [{ "name": "Authorization", "env": "PW_MCP_TOKEN", "prefix": "Bearer " }],
  "toolMap": { "navigate": { "tool": "...", "args": { } }, "read": { }, "click": { }, "type": { }, "submit": { }, "extract": { "from": "read" } }
}
```

- `stdio` stacks carry `command` and `args` instead of `url`. `builtin` stacks (raw CDP) carry `adapter` and no `toolMap`.
- `headers[]` holds a header **name** and an environment variable **name** (`env`, matching `^[A-Z_][A-Z0-9_]*$`), plus an optional literal `prefix`. There is no value field. The server reads `process.env[env]` only when it connects.
- Preset-only fields: `builtin: true`, and `engine: "legacy"` where the stack cannot run through the verb engine.

## 3. Verbs and placeholders

| Verb | Meaning | Placeholders |
|---|---|---|
| `navigate` | load a URL | `{{url}}` |
| `read` | the stack's page-state tool; its output is kept as `lastRead` | none |
| `click` | activate an element described by a label or selector | `{{target}}` |
| `type` | put text in a form field identified by its `name` attribute | `{{field}}`, `{{text}}` |
| `submit` | activate the form's submit control | none |
| `extract` | pull a named value out of page text | `{{query}}` |

- `extract` is satisfied by `{ "from": "read" }`: the value is extracted by the scenario's regular expression from text the stack already returned (the last read or action response). No server call, no tokens. A stack MAY instead map `extract` to a tool (targeted find); the engine then calls it with `{{query}}`.
- Template substitution: a string that is exactly `"{{x}}"` is replaced by the value with its JSON type; `"{{x|int}}"` yields an integer; a placeholder inside a longer string is replaced as text. Unknown placeholders are rejected at registration.
- `bind`: `{ "node": { "from": "read", "pattern": "\\[(\\d+)\\] input \\w+ name='{{field}}'" } }`, referenced as `{{bind.node|int}}`. The pattern is matched against the last `read` output, group 1 is used; no match fails the call with a specific reason. This is how an id-addressed server (Glazyr) is expressed without adapter code. A selector-addressed server (Playwright MCP) uses no `bind`.

## 4. Engine

`runVerbScenario(stack, scenario)`: connect (guarded), then for each step apply the verb's mapping: fill the template, `callTool`, record the response with `counter.recordMcp` (the built-in counting path), keep the response text for `bind`/`extract`. Steps are data (`{verb, ...}`), not code that names tools. Content-based branching is allowed (S1 reads after `submit` only if the submit response does not already show the confirmation page), stack names are not.

Scenarios available to the engine: **S1** and **S4**. S2 needs Glazyr's out-of-band page-settle wait and S3 kills processes; neither is expressible in six verbs, so registry runs reject them with that reason.

## 5. Built-in presets and the invariant

- Built-ins keep running through the legacy path by default (`harness/index.js` and the legacy adapters, byte-identical). `engine: "verbs"` runs a preset through the registry engine: this is how the P1 gate proves the Glazyr preset's toolMap reproduces S1 token totals (`bind` included).
- `POST /api/runs` on a built-in uses the legacy engine; on a user stack, the verb engine. Raw CDP is `builtin` transport: not an MCP server, so no `toolMap`, legacy engine only.
- The existing three-stack Run-page flow (`POST /api/run`) and the committed fixture are not touched.

## 6. Receipts

`computeReceiptFor(results, config)` reproduces `computeReceipt` for any number of stacks (stack order = result order; `winner` = lowest `tokensPerCorrectTask` among passes, else `none`; `additionalTasks` vs the winner). A parity test asserts it equals `computeReceipt` on the same three results. A single-stack receipt has one `stacks[]` entry. A failed run has `success: false` and the reason in the run record (`GET`-able), not in the receipt.

## 7. Safety

- **Host policy** (`security.js`): scheme must be `http`/`https`; no userinfo; blocked hostnames (`metadata.google.internal`, `metadata`, `instance-data`, ...) and blocked ranges (`169.254.0.0/16` incl. `169.254.169.254`, `fe80::/10`, `fd00:ec2::254`, `100.100.100.200`). Hostnames are resolved and every address is checked. Loopback and private ranges remain allowed (local servers are the main use).
- **Connect time:** the same check runs again before every connection and on every request through a guarded `fetch` (`redirect: 'manual'`; a redirect is an error). Residual risk: a DNS answer can change between the check and the socket connect (rebinding); documented, not closed.
- **Timeouts:** each registry run is a child process (`registry-run.js`) with a wall-clock timeout (`MIERUKA_RUN_TIMEOUT_MS`, default 300 000 ms), killed on expiry; each tool call also has a per-call timeout. The existing harness has no per-run timeout (only the MCP SDK's 60 s per-request default and the soak loop's 10 min), so this is added for registry runs only.
- **Response cap:** a single tool response above 8 MB fails the run.
- **stdio gate:** `POST /api/stacks` accepts `stdio` only when `MIERUKA_ALLOW_STDIO_STACKS=1` and the request comes from loopback.
- **Secrets:** structural (no value field) plus heuristic rejection of key-like strings.

## 8. Dashboard

Stacks view `/stacks` (register form, list with validation status, delete for user stacks, recent registry runs). The Run page gains a picker beside Scenario and Model: `All built-in stacks` (default, unchanged flow) plus each registered stack. `/receipt` and `/trace` fall back to the receipts store for registry run ids; existing ids behave as before. History is unchanged.

## 9. Gates

- P1: Glazyr preset through the verb engine reproduces an existing S1 receipt with identical token totals.
- P4: stock Playwright MCP over HTTP registered by configuration, S1 and S4 run, receipts field-for-field in the built-in shape. If it needs adapter code or a computed argument beyond a JSON template (no `bind`), stop and report.
