# Mieruka — Requirements

Notation: EARS (Easy Approach to Requirements Syntax).  
Scope: must-have requirements only. Stretch items (10–11) and non-goals are excluded.

---

## REQ-01 — Parallel benchmark execution

WHEN a user starts a benchmark run,
THE SYSTEM SHALL execute the same fixed task through all three stacks — Glazyr MCP, Playwright MCP, and raw CDP — using the same model and the same task definition for all three.

**Notes:**
- Playwright MCP is the headline baseline (the standard browser server a Kiro user would install).
- The task definition, target site, and model are held constant across stacks.
- Harness source is public (open repo); constants are visible in the harness, not hardcoded in results.

---

## REQ-02 — Per-run data recording

WHEN either stack completes a task,
THE SYSTEM SHALL record: total tokens served to the agent, task success (pass/fail against a deterministic correctness check), and wall-clock latency.

---

## REQ-03 — Itemized receipt

WHEN a run finishes,
THE SYSTEM SHALL present an itemized receipt showing, for each stack:
- total tokens consumed,
- tokens per correctly completed task,
- estimated cost (USD),
- wall-clock latency,
- correctness result (pass/fail),
- a "what the savings bought" line — the number of additional equivalent tasks the saved token budget could fund.

---

## REQ-04 — Raw trace and one-click rerun

WHEN a user opens the raw trace for a run,
THE SYSTEM SHALL display the full per-action token log and provide a one-click action to rerun the same task with the same model and task constants.

---

## REQ-05 — Fixed scenario set

THE SYSTEM SHALL ship with at least three fixed, reproducible scenarios:

| ID | Scenario | Key signal |
|----|----------|------------|
| S1 | JS-heavy find-a-fact + form submit | token cost of DOM-heavy interaction |
| S2 | Multi-page research with citations | token cost of multi-step navigation |
| S3 | Session Stitch — kill the agent process mid-task, restart, resume with the same page and form state | tokens-to-resume vs. cold restart |

---

## REQ-06 — Honest non-win scenario

THE SYSTEM SHALL include at least one scenario where Glazyr does not win on tokens (plain-text article reading is the designated case) and SHALL display that result alongside the win scenarios without filtering or reordering.

---

## REQ-07 — Kiro Crew packaging and open-source publication

THE SYSTEM SHALL be packaged as a Kiro Crew app with:
- a dashboard UI,
- agent configs in `.kiro/agents/` (Runner, Verifier, Reporter),
- MCP server wiring in `.kiro/settings/mcp.json`,
- persistent app state.

THE SYSTEM SHALL be published to a public GitHub repository under an OSI-approved license with the `/.kiro` directory present at the repo root and never gitignored.

---

## REQ-08 — Regression benchmark hook

WHEN browser-adapter code changes,
THE SYSTEM SHALL run the regression benchmark via a Kiro hook and SHALL fail the build if tokens-per-task regresses beyond the stated tolerance for any scenario.

---

## REQ-09 — Glazyr dependency disclosure

THE SYSTEM SHALL declare `@glazyr/mcp@0.3.3` (pre-existing, MIT) as a named dependency in the project manifest and documentation.
Glazyr is consumed as-is; no new Glazyr features are introduced by this project.

---

## Acceptance criteria (traceability)

| Criterion | REQ |
|-----------|-----|
| Full 3-minute demo reproducible from clean checkout | REQ-01, REQ-05 |
| Benchmark reproduces the published ordering on a fresh three-scenario run (S1 + S2 + S3, summed tokens per stack): Glazyr fewest, raw CDP most. Ordering only; absolute totals are not compared with the published figures | REQ-02, REQ-03 |
| Repo passes Kiroween submission checklist (public GitHub, OSI license, `/.kiro` at root, demo video, write-up) | REQ-07, REQ-09 |
| Kiro usage is real build infrastructure (spec, hooks, steering, MCP, agents, Crew), not staged screenshots | REQ-07, REQ-08 |
