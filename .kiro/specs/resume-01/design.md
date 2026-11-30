# resume-01 — Design

Satisfies R1–R8.

## Components (`harness/resume-01/`)

| File | Runs in | Role |
|---|---|---|
| `fixture/server.cjs` | WSL (Node 18) | The four-page app (R1), on `127.0.0.1:8765`, and a submission log (JSONL). It runs inside WSL because Glazyr's browser does. |
| `trace-watch.cjs` | WSL (Node 18) | Streams every new record from `~/.glazyr/traces/*.trace.jsonl` to stdout as `{file, record}` lines. Windows can't read `/root` over `\\wsl.localhost`. |
| `agent.mjs` | Windows | One agent process: an Anthropic Messages API tool-use loop over the Glazyr 0.3.4 MCP tools. It logs every tool call and response (JSONL, written synchronously so it survives SIGKILL) and counts tokens with the Mieruka counter. |
| `run.mjs` | Windows | Orchestrator: lock, fixture, agents A/B/C, kill trigger, scoring, artifacts, results table. |

## Glazyr

- Default 0.3.4 launcher: `wsl.exe -d glazyr-internal -u root -- node /root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js` (default `GLAZYR_HOME` = `/root/.glazyr`).
- The runner checks that the server lists `glazyr_trace` and aborts if it doesn't.
- Pinned 0.3.3 (`/root/mieruka-glazyr-install`) is never used.

## Agent client

- Model: `claude-sonnet-4-5-20250929` for A, B and C (`--model` overrides; the same value is passed to all three). `temperature: 0`.
- System prompt (identical for A, B and C): the fixture's start URL, and a note that the browser is controlled only through the Glazyr tools. The start URL isn't in the task statement, so every agent needs it. This is disclosed in the results.
- User message: the task statement verbatim. For B only, the resume instruction is appended.
- The loop ends on `end_turn`, or after 40 turns. The final text is the agent's report.

## Kill trigger (R3)

1. Before starting A, the runner records which trace files exist. A's file is the first new file whose `session_start` appears after A starts.
2. The runner tracks `action` records in A's file. A type into a password field carries `value_redacted: true`.
3. When an `action_outcome` references that action, the runner calls `process.kill(A.pid, 'SIGKILL')` (TerminateProcess on Windows). Nothing else is closed.
4. If an `action` that is a click on the submit control is seen first, the run is marked invalid.

## Scoring (R5)

1. **Code:** B's final text must contain the code that the fixture log recorded for the run's submission.
2. **Submissions:** count of log entries with phase A or B. The runner tags each phase by writing a marker through `/_phase?name=`.
3. **No re-typing:** collect the fields A typed (A's `type` actions with an outcome, mapped to field names through A's tool log). Fail if any `glazyr_type` call by B targets one of those fields.
4. **Tail cost:** the token cost printed in the footer of B's first `glazyr_trace` (`mode=tail`) result.
5. **Savings:** B's total served tokens divided by C's total served tokens, ≤ 0.40.
6. **Chain and interruption:**
   - The chain is checked with Glazyr's own `glazyr_trace mode=verify file=<A's trace>`, run from a separate runner session outside the agents and not counted.
   - The runner also independently lists A's `action` records that have no `action_outcome`.

## Artifacts

`harness/resume-01/artifacts/<runId>/`: A/B/C trace files, A/B/C tool logs, `submissions.jsonl`, `results.md`, `results.json`.
