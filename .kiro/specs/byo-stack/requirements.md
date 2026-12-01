# byo-stack — Requirements

Feature: **bring your own stack.** A user registers any MCP server (over HTTP or stdio) as a benchmark stack by configuration alone, and Mieruka runs the same verb-level scenarios against it and produces a receipt in the existing receipt shape.

Scope guard (INVARIANT): the existing benchmark does not move. Built-in runs, the dashboard totals (Glazyr 52,790 / Playwright MCP 312,403 / raw CDP 3,885,586, the sum of S1-S4 in the committed fixture `app/state/runs.json`) and the current receipt shape keep their behaviour exactly. The 103 existing tests stay green throughout. Legacy adapters, scenarios, verifier, reporter and the `/api/run` flow are not edited.

---

## BYO-01 — Stack registry

THE SYSTEM SHALL keep stacks in `app/state/stacks.json`. Each stack has an id, name, transport (`http` | `stdio`, plus `builtin` for in-process drivers), an endpoint (`url`, or `command` + `args`), optional headers, and a `toolMap`.
THE SYSTEM SHALL provide the three built-in stacks (Glazyr, Playwright MCP, raw CDP) as **presets** of the registry. Preset definitions are owned by code; the file can neither alter nor remove them.

## BYO-02 — Six canonical verbs

THE SYSTEM SHALL express registry-run scenarios using six canonical verbs only: `navigate`, `read`, `click`, `type`, `submit`, `extract`. A scenario never names a stack-specific tool.

## BYO-03 — Tool map

THE SYSTEM SHALL map each canonical verb, per stack, to that server's tool name and a JSON argument template with `{{placeholder}}` substitution.
WHERE a server addresses page elements by ids it hands out in its own read output (Glazyr's node ids), a mapping MAY declare `bind` rules: a regular-expression capture over the most recent `read` output, referenced from the template. `bind` is optional configuration, never code, and a stack that addresses elements by selector does not use it.

## BYO-04 — Registration validation

WHEN a stack is registered, THE SYSTEM SHALL connect to the server, list its tools, and confirm that every canonical verb is mapped to a tool the server offers, that the template supplies every required argument of that tool, and that the template uses only placeholders its verb provides.
IF any check fails, THE SYSTEM SHALL reject the registration with the specific reason (which verb, which tool, which argument) and SHALL NOT store the stack.

## BYO-05 — No secrets in files

THE SYSTEM SHALL reference every header secret by the **name** of an environment variable, never by value.
IF a registration contains a raw secret (a header value, URL credentials, or a string that looks like a key or token), THE SYSTEM SHALL reject it.

## BYO-06 — Endpoints

THE SYSTEM SHALL provide:
- `POST /api/stacks` register and validate;
- `GET /api/stacks` list, built-ins first;
- `DELETE /api/stacks/:id` delete, user stacks only;
- `POST /api/runs {stackId, scenarioId, model}` start a run, returning a receipt id;
- `GET /api/receipts/:id` the receipt, in the exact current receipt shape.

## BYO-07 — Safety

THE SYSTEM SHALL reject `169.254.169.254`, the other cloud-metadata addresses and hostnames, and link-local addresses, at registration **and** at connect time (including every address a hostname resolves to, and every redirect).
THE SYSTEM SHALL apply a wall-clock timeout to every registry run and kill the run when it expires.
IF a stack's endpoint is dead, slow or hostile, THE SYSTEM SHALL fail only that run, with a reason, and leave every other run and the server unaffected.
WHILE the server is not explicitly configured for it, THE SYSTEM SHALL refuse to register `stdio` stacks through the API, because a stdio stack executes a local command.

## BYO-08 — Receipts

THE SYSTEM SHALL return registry-run receipts with the same fields as built-in receipts: `runId`, `scenarioId`, `model`, `generatedAt`, `winner`, and `stacks[]` entries with `stack`, `tokensTotal`, `tokensPerCorrectTask`, `estimatedCostUSD`, `latencyMs`, `success`, `additionalTasks`, `savingsSummary`.
THE SYSTEM SHALL count tokens with the existing Mieruka method (Glazyr `tokens_this_read`, otherwise tiktoken on tool arguments and response text) and verify correctness with the existing verifier.

## BYO-09 — Dashboard

THE SYSTEM SHALL provide a Stacks view (register form, stack list with validation status, delete for user stacks) and a stack picker on the Run page beside Scenario and Model, in the existing dark theme.
THE SYSTEM SHALL leave the data shown in the existing views unchanged. The default picker choice keeps today's behaviour (all three built-in stacks).

## BYO-10 — Proof

THE SYSTEM SHALL demonstrate the feature with a stock Playwright MCP served over HTTP, registered by configuration only (no new adapter code, no argument computed beyond a JSON template), running S1 and S4, with receipts matching the built-in receipt shape field for field.
IF the proof cannot pass without new adapter code or a computed argument beyond a JSON template, THEN the work SHALL stop and report where it broke; a partial feature SHALL NOT ship.

## BYO-11 — Documentation

THE SYSTEM SHALL document the feature in the README under "Bring your own stack", with the proof's registration as the worked example, verbatim.
