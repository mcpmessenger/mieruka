# Mieruka — requirements draft (paste-into-Kiro brief)

**Purpose:** This is the input for Kiro's spec flow. Paste it into Kiro and ask for a Requirements-First spec at `.kiro/specs/mieruka/` — Kiro will generate `requirements.md`, `design.md`, and `tasks.md` from it, one stage at a time, with approval at each step. Do not paste it as the spec itself; it is the brief the spec is built from.

**Product:** Mieruka (見える化, "making visible") — a Kiro Crew app and live benchmark lab that runs the same real browser task through three stacks (Glazyr MCP vs. Playwright MCP vs. raw CDP dump driver) and scores **tokens per correctly completed task**. Token economics is the primary interface, not a side metric.

## Scoping rule

**Demo-backwards:** every requirement must serve a beat of the 3-minute video. If it does not show up in the video, it is stretch or cut. The video beats are: (1) two agents, same task; (2) both stacks run side by side with live token counters; (3) outcomes + correctness checks; (4) the token/cost comparison with scenario and model settings visible; (5) raw trace + one-click rerun; (6) Crew dashboard, Kiro spec, regression-benchmark hook. Plus the Session Stitch beat: kill the agent process mid-task on camera, restart it, same page and form state still there.

## Must-have requirements (EARS)

1. **WHEN** a user starts a benchmark run, **THE SYSTEM SHALL** execute the same fixed task through all three stacks — Glazyr, Playwright MCP, and raw CDP — using the same model and the same task definition for all three. Playwright MCP is the headline baseline: the standard browser server a Kiro user would install.
2. **WHEN** either stack completes a task, **THE SYSTEM SHALL** record total tokens served to the agent, task success (pass/fail against a deterministic correctness check), and wall-clock latency.
3. **WHEN** a run finishes, **THE SYSTEM SHALL** present an itemized receipt showing, per stack: total tokens, tokens per correctly completed task, estimated cost, latency, and correctness — plus the "what the savings bought" line (extra pages/evidence the saved budget affords).
4. **WHEN** a user opens the raw trace, **THE SYSTEM SHALL** show the full per-action token log and offer a one-click rerun of the same task with the same constants.
5. **THE SYSTEM SHALL** ship with at least three fixed, reproducible scenarios: (a) JS-heavy find-a-fact + form submit; (b) multi-page research with citations; (c) Session Stitch — process kill mid-task, restart, resume with the same page/form state, tokens-to-resume shown against a cold restart.
6. **THE SYSTEM SHALL** include at least one scenario where Glazyr does NOT win on tokens (plain text extraction wins simple article reading) and display it honestly alongside the wins.
7. **THE SYSTEM SHALL** be packaged as a Kiro Crew app (dashboard UI, agents, MCP servers, persistent app state) with a public GitHub repo, an OSI license, and a `/.kiro` directory at the repo root (never gitignored).
8. **WHEN** browser-adapter code changes, **THE SYSTEM SHALL** run the regression benchmark via a Kiro hook and fail the build if tokens-per-task regresses.
9. **THE SYSTEM SHALL** disclose Glazyr (`@glazyr/mcp@0.3.3`, pre-existing, MIT) as a dependency in the submission — Glazyr is consumed as-is; no new Glazyr features are part of this project.

## Should-have (stretch — only if the must-haves are green by Dec 2)

10. Scheduled re-runs / monitoring via Crew scheduled jobs (re-run a scenario daily, alert on regression).
11. A hosted replay cockpit: recorded real runs a judge can watch without installing anything (judges may score from video and text alone; Glazyr is Linux/WSL only).

## Explicit non-goals (cut)

- No new Glazyr features or fork changes. 0.3.3 as-is.
- No certification claims of any kind (not a WCAG certifier, not a security auditor) — Mieruka reports measurements, not verdicts.
- No third-party benchmark suites, no leaderboard, no multi-language support beyond the harness's own tasks.
- No Skeleton Crew / Costume Contest side-quests. Frankenstein only.

## Acceptance criteria

- The full 3-minute demo (both stacks, all beats, Session Stitch) is reproducible on demand from a clean checkout by following the README.
- The harness reproduces the published ordering on the benchmark tasks (Glazyr 8,775 vs. raw CDP 114,737 on the three-task comparison) within a stated tolerance — the numbers are measured, not hardcoded.
- The repo passes the Kiroween submission checklist: public GitHub, OSI license, `/.kiro` at root with specs, hooks, steering, agents, and MCP settings; demo video <3 min on YouTube; Kiro write-up explains specs/hooks/steering/MCP/agents/Crew.
- Kiro usage is real build infrastructure (spec-driven implementation, hooks that run, steering the agent actually follows), not screenshots staged for the submission.

## Kiro features the build must exercise (for the write-up)

- Spec-driven development: requirements → design → tasks, approved at each stage.
- Custom agents: Runner (drives both stacks), Verifier (correctness checks), Reporter (receipt + comparison) — JSON configs in `.kiro/agents/` with `mcpServers` pointing at Glazyr.
- Hooks: regression-benchmark hook on adapter changes; steering that bans raw page dumps and cherry-picked tasks.
- MCP: Glazyr as the MCP server in `.kiro/settings/mcp.json`.
- Crew: the Crew app wrapper, scheduled jobs (stretch), dashboard pages.
