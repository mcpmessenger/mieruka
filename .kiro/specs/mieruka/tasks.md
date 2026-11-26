# Mieruka — Tasks

Derived from requirements.md and design.md. Each task is atomic enough to implement and verify independently. Tasks are ordered by dependency; later tasks may not start until their listed blockers are complete.

---

## T01 — Repo scaffold (verify + config)

**Satisfies:** REQ-07
**Blockers:** none

The directory structure, `.kiro/` contents, `README.md`, and `LICENSE` are already committed and pushed. This task is verify-only plus one new file.

- Confirm `.kiro/` is present at repo root and not listed in `.gitignore`.
- Confirm `git ls-files .kiro/` returns all spec, steering, agent, hook, and settings files.
- Confirm `README.md` and `LICENSE` exist.
- Add `harness/config.json` with an initial `modelRate` map (model name → USD per token) as a placeholder.

**Done when:** the `.gitignore` check passes, all `.kiro/` files are tracked, and `harness/config.json` is committed.

---

## T02 — Adapter interface and counter module

**Satisfies:** REQ-01, REQ-02
**Blockers:** T01

- Define the `AdapterResult` and `ActionRecord` TypeScript interfaces (or JSDoc equivalents) in `harness/adapters/types.js`.
- Implement `harness/counter.js`: wraps an MCP tool call or CDP roundtrip, reads `usage.input_tokens` / `usage.output_tokens` from the response, appends an `ActionRecord`, and returns the accumulated totals.
- For raw CDP, implement tiktoken `cl100k_base` counting of request/response string pairs as a fallback path in `counter.js`.
- Write unit tests: given a mock MCP response with known `usage` fields, `counter.js` returns the correct `tokensIn`, `tokensOut`, `tokensTotal`, and one `ActionRecord` entry.

**Done when:** unit tests pass; `counter.js` handles both the MCP path and the CDP tiktoken path without throwing.

---

## T03 — Glazyr adapter

**Satisfies:** REQ-01, REQ-09
**Blockers:** T02

- Implement `harness/adapters/glazyr.js` conforming to `AdapterResult`.
- Connect to `@glazyr/mcp@0.3.3` via the WSL launcher defined in `.kiro/settings/mcp.json`.
- Route all tool calls through `counter.js`.
- Add `@glazyr/mcp` to `package.json` dependencies at version `0.3.3` with an MIT license note.

**Done when:** adapter connects, executes one tool call against a live Glazyr session, and returns a valid `AdapterResult` with non-zero token counts.

---

## T04 — Playwright MCP adapter

**Satisfies:** REQ-01
**Blockers:** T02

- Implement `harness/adapters/playwright.js` conforming to `AdapterResult`.
- Connect to `@playwright/mcp@latest --headless --browser chromium` as configured in `.kiro/settings/mcp.json`.
- Route all tool calls through `counter.js`.

**Done when:** adapter connects, executes one tool call, and returns a valid `AdapterResult` with non-zero token counts.

---

## T05 — Raw CDP adapter

**Satisfies:** REQ-01
**Blockers:** T02

- Implement `harness/adapters/cdp.js` conforming to `AdapterResult`.
- Launch a headless Chromium via CDP directly (no MCP layer).
- On each step, serialise the full DOM and pass it as context; count tokens via the tiktoken path in `counter.js`.

**Done when:** adapter navigates to a URL, serialises the DOM, and returns a valid `AdapterResult` with non-zero token counts computed by tiktoken.

---

## T06 — Harness orchestrator

**Satisfies:** REQ-01, REQ-02
**Blockers:** T03, T04, T05

- Implement `harness/index.js`: accepts a `--scenario` flag, loads the named scenario, runs all three adapters against it sequentially (or in parallel with a flag), and writes an `AdapterResult` JSON file per adapter to `harness/results/`.
- Accept `--model` flag; read `modelRate` from `harness/config.json` for that model.
- Accept `--regression-check` flag (used by T13).

**Done when:** `node harness/index.js --scenario s1` completes without error and writes three result files to `harness/results/`.

---

## T07 — Verifier

**Satisfies:** REQ-02
**Blockers:** T06

- Implement `harness/verifier.js`: for each scenario, define a deterministic correctness check function that inspects the adapter's output and sets `success: true/false`.
- Register check functions for S1, S2, S3, S4.
- The orchestrator calls `verifier.js` after each adapter run and writes `success` into the result file.

**Done when:** verifier correctly sets `success: false` for a deliberately broken S1 run (e.g., wrong expected string) and `success: true` for a correct one.

---

## T08 — Scenario S1: JS-heavy find-a-fact + form submit

**Satisfies:** REQ-05 (S1)
**Blockers:** T06, T07

- Implement `harness/scenarios/s1-find-and-submit.js` with a fixed target URL, expected fact value, and form fields.
- Correctness check: form submission HTTP response code 2xx and extracted fact matches expected string.
- Run S1 through all three adapters end-to-end; confirm all three produce `AdapterResult` records.

**Done when:** `node harness/index.js --scenario s1` produces three result files, all with `success: true` on a live run.

---

## T09 — Scenario S2: multi-page research with citations

**Satisfies:** REQ-05 (S2)
**Blockers:** T06, T07

- Implement `harness/scenarios/s2-research-citations.js` with a fixed research question, expected domains (≥ 3), and expected fact value.
- Correctness check: answer contains ≥ 3 URLs from expected domains and fact value matches.

**Done when:** `node harness/index.js --scenario s2` produces three result files with correct `success` values.

---

## T10 — Scenario S3: Session Stitch

**Satisfies:** REQ-05 (S3)
**Blockers:** T06, T07

- Implement `harness/scenarios/s3-session-stitch.js`:
  - Phase 1: fill a multi-field form, snapshot page/field state to `harness/results/s3-snapshot.json`, then programmatically kill the agent process.
  - Phase 2: restart the harness, load the snapshot, resume from that state, complete the form submission.
  - Record tokens for Phase 2 only as "tokens-to-resume"; record a parallel cold-restart token count for comparison.
- Correctness check: resumed state matches snapshot; form submits successfully.

**Done when:** S3 run produces a result file with `success: true` and both tokens-to-resume and cold-restart token counts populated.

---

## T11 — Scenario S4: plain-text extraction (non-win candidate)

**Satisfies:** REQ-06
**Blockers:** T06, T07

- Implement `harness/scenarios/s4-plain-text.js` with a fixed plain-text article URL and expected paragraph.
- Correctness check: extracted text matches expected paragraph (fuzzy match, ≥ 95 % character overlap).
- Record results honestly as measured; apply no special handling or outcome filtering.

**Done when:** `node harness/index.js --scenario s4` produces three result files; the winner is recorded as measured, whichever stack it is.

---

## T12 — Reporter and receipt

**Satisfies:** REQ-03, REQ-04
**Blockers:** T07

- Implement the Reporter agent (`app/`) or a `harness/reporter.js` module that reads the three `AdapterResult` files for a run and produces a receipt object:
  - per-stack: `tokensTotal`, `tokensPerCorrectTask`, `estimatedCostUSD`, `latencyMs`, `success`.
  - `additionalTasks = floor((loserTokens - winnerTokens) / winnerTokens)` for each losing stack vs. the winner.
- Persist the receipt into the run record in `app/state/`.
- Implement the raw trace view: return the full `actions` array for a given stack + run (REQ-04).

**Done when:** given three known `AdapterResult` fixtures, the reporter returns a receipt with correct `additionalTasks` values (verify by hand against the formula).

---

## T13 — Regression benchmark hook

**Satisfies:** REQ-08
**Blockers:** T08

- Run `node harness/index.js --scenario s1` on the real target and commit the resulting `AdapterResult` values as `harness/baselines.json`. These are S1-only baselines measured at implementation time. The published three-task totals (Glazyr 8,775 / raw CDP 114,737) are aggregate figures across all scenarios and must not be copied in as S1 baselines.
- Implement the `--regression-check` path in `harness/index.js`: compare each adapter's `tokensTotal` against the S1 baseline; exit non-zero if any of the three adapters exceeds its baseline by more than 10 %.
- Create `.kiro/hooks/regression-benchmark.json` with trigger `fileSave` on `harness/adapters/**` and command `node harness/index.js --scenario s1 --regression-check`.

**Done when:** manually inflating a token count in a fixture causes the hook to exit non-zero; a normal run exits zero.

---

## T14 — Kiro agent configs

**Satisfies:** REQ-07
**Blockers:** T01

- Write `.kiro/agents/runner.json`: system prompt instructs the Runner to call `harness/index.js` with the user-specified scenario and model; `mcpServers` lists glazyr and playwright.
- Write `.kiro/agents/verifier.json`: system prompt instructs the Verifier to run `harness/verifier.js` and report pass/fail per adapter. No `mcpServers`.
- Write `.kiro/agents/reporter.json`: system prompt instructs the Reporter to call the receipt module and format the output for the dashboard. No `mcpServers`.

**Done when:** all three JSON files are valid and reference MCP server names that exist in `.kiro/settings/mcp.json`.

---

## T15 — Crew dashboard

**Satisfies:** REQ-03, REQ-04, REQ-07
**Blockers:** T12, T14

- Implement the five dashboard pages defined in design.md §10: Run, Receipt, Trace, History, About.
- Run page: scenario selector (S1–S4 in fixed order), model selector, "Start run" button, live token counters per stack.
- Receipt page: render the receipt object from app state; "what the savings bought" line is visually prominent.
- Trace page: render `actions` array for selected stack + run; one-click rerun button that calls the Runner agent with the same constants.
- History page: tabular list of all runs, sortable by date / scenario / stack winner.
- About page: Glazyr version and license, tiktoken note, harness source link, methodology. If no live scenario shows a Glazyr token loss, the About page must include the published plain-text extraction comparison (text extraction 6,804 vs Glazyr 7,108 on Wikipedia) as the documented losing case, with source noted.
- Scenario order is fixed (S1, S2, S3, S4) on all pages; no reordering by outcome.

**Done when:** all five pages render without error from a seeded `app/state/` fixture; the Receipt page correctly shows all three stacks.

---

## T16 — Glazyr dependency disclosure

**Satisfies:** REQ-09
**Blockers:** T01

- `package.json` lists `@glazyr/mcp` at `0.3.3`.
- `README.md` includes a Dependencies section naming Glazyr, its version, and its MIT license.
- `app/` About page (T15) names Glazyr 0.3.3 and states it is consumed as-is with no modifications.

**Done when:** `package.json`, `README.md`, and the About page all reference `@glazyr/mcp@0.3.3` with license.

---

## T17 — End-to-end demo validation

**Satisfies:** all acceptance criteria
**Blockers:** T08, T09, T10, T11, T13, T15, T16

- Follow the README from a clean checkout and confirm all seven video beats are reachable:
  1. Two stacks, same task.
  2. Both stacks run side by side with live token counters.
  3. Outcomes + correctness checks.
  4. Token/cost comparison with scenario and model settings visible.
  5. Raw trace + one-click rerun.
  6. Crew dashboard, Kiro spec, regression-benchmark hook.
  7. Session Stitch: kill mid-task, restart, same state.
- Confirm the published ordering is reproduced on a fresh three-scenario run (S1 + S2 + S3, summed tokens per stack): Glazyr uses the fewest tokens and raw CDP the most. Ordering only; absolute totals are not compared with the published figures.
- Confirm S4 is displayed with its measured outcome. If no measured scenario shows a Glazyr loss, verify the About page carries the published plain-text extraction comparison (text extraction 6,804 vs Glazyr 7,108 on Wikipedia) as the documented losing case.

**Done when:** all seven beats pass on a clean checkout with no manual fixups; S4 outcome is displayed as measured.
