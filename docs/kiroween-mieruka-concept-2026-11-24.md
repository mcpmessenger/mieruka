# Mieruka — Kiroween 2026 concept brief

**Hackathon:** Kiroween 2026 (Devpost) — $100,000+ pool, $30,000 first place
**Deadline:** Friday, December 4, 2026, 2:00 PM PT / 4:00 PM CT
**Category:** Frankenstein (stitch together incompatible technologies into one app)
**Concept date:** Nov 24, 2026 (name locked Nov 24 ~11:43 PM CT)

## The name

**Mieruka** (見える化, pronounced mee-eh-roo-kah) — a real Japanese business word meaning "making things visible." It comes from lean manufacturing: make waste visible so you can fix it. The product does exactly that for token waste. It also echoes the tool it is built in: Kiro comes from Japanese きろ / 岐路, "crossroads." A Japanese-named entry for a Japanese-named tool.
- Domain: mieruka.dev likely available (checked Nov 24; .app and .com taken).
- Supersedes the earlier "Browse Crew" concept (shopping price-comparison demo — CUT Nov 24; token savings must be the product, not a footnote).

## The idea in one line

A live benchmark and observability lab that runs the same real browser task through three stacks — Glazyr vs. Playwright MCP vs. raw CDP dumps — and scores **tokens per correctly completed task**, with the savings as the headline metric. Playwright MCP is the headline baseline: it is the standard browser server a Kiro user would actually install, and the biggest token number in the published benchmark (130,993 vs. Glazyr's 8,775, ~15×). Raw CDP is the no-tooling floor.

## Why this wins

- **The savings ARE the product.** Not a counter in the corner — token economics is the primary interface. The app answers: "what did those saved tokens buy?" More pages, more evidence, more verified work.
- **Three-model consensus.** GPT, Claude, and Manus were all asked independently; all three converged on making the comparison the product (GPT's token-economy framing, Claude's Token Autopsy, Manus's Context Autopsy as his #1 pick).
- **Honest by design.** The anti-rigging rules are part of the product: publish the harness, keep task/model/site constant, show task success and latency beside token count, and include at least one case where Glazyr does *not* win (plain text extraction wins simple article reading — the README says so).
- **A real tool, not a demo prop.** Teams choosing browser tooling would actually use this to evaluate stacks. That is the Impact criterion.
- **Bonus lanes stack:** Best Startup Project ($10,000 — Will is a founder, glazyr.com is the startup site), Best Kiro Crew App ($1,000 — ship it as a Crew app), Best Demo ($1,000), plus Social Blitz and Bonus Blog (cheap — do both).

## The demo task (the 3-minute video)

Two identical agents, same task: navigate a JS-heavy site, find a fact, submit a form.

- **0:00–0:15** — Open with the two agents and the same task.
- **0:15–1:10** — Run the stacks side by side — the video spotlights Glazyr vs. Playwright MCP, the receipt shows all three; page actions and token counters climb.
- **1:10–1:35** — Both outcomes and correctness checks — not just token totals.
- **1:35–2:05** — The token and cost comparison, with the benchmark scenario and model settings visible on screen.
- **2:05–2:35** — Open the raw trace, one-click rerun; show the script and scoring criteria.
- **2:35–3:00** — Flash the Crew dashboard, the Kiro spec, and the hook that runs regression benchmarks when browser-adapter code changes.

**Showcased scenario (folded in): Session Stitch.** Kill the agent process mid-task on camera, restart it — same page and form state still there, tokens-to-resume tiny vs. a cold restart that must re-read the page. This is Glazyr's 0.3.3 resident-survival edge, demonstrated, not claimed.

## What gets built

| Piece | What it is |
|---|---|
| Kiro Crew app | Mieruka itself: dashboard UI, agents, MCP servers, persistent app state. The repo judges open. |
| Benchmark harness | Runs a task through three stacks — Glazyr MCP, Playwright MCP (`@playwright/mcp`), and a raw CDP dump driver — counts every token served, checks correctness, records latency. Published in the repo — auditable. |
| Task scenarios | 3–4 fixed, reproducible tasks (JS-heavy find-a-fact + form submit; multi-page research; Session Stitch resume). Task, model, and site held constant across stacks. |
| Receipt view | Every run ends with an itemized receipt: tokens per stack, tokens per correct task, cost, latency, correctness — plus the "what the savings bought" line. |
| Spec (`.kiro/specs/mieruka/`) | `requirements.md` (EARS), `design.md`, `tasks.md` — written first, Kiro implements from it. |
| Steering (`.kiro/steering/`) | `product.md`, `tech.md`, `structure.md`, plus a benchmark-honesty doc ("never cherry-pick a task; always show success + latency; always include a losing case"). |
| Hooks (`.kiro/hooks/`) | Regression-benchmark hook: runs the benchmark suite when browser-adapter code changes; fails the build if tokens-per-task regresses. |
| Agents (`.kiro/agents/`) | Runner agent (drives both stacks), Verifier agent (correctness checks), Reporter agent (receipt + comparison). Each with `mcpServers` pointing at Glazyr. |

## Hard rules (from the Devpost rules page, verified Nov 24)

- New project only, built Oct 30–Dec 4, 2026. Glazyr predates the window, so the entry is the NEW Mieruka app — Glazyr is a dependency, disclosed in the submission. Pre-existing code must be disclosed.
- Public GitHub repo, OSI license file, `/.kiro` directory at the root. **Do NOT gitignore `.kiro`** — that disqualifies. "Insufficient use of Kiro" is a disqualification gate.
- Demo video under 3 minutes, public on YouTube, showing the project working.
- Written write-up on how Kiro was used (specs, hooks, steering, MCP, custom agents, Crew).
- Kiro credits: one-time 4,000 credits; request form closes **Tue Dec 1, 12:00 PM PT**; allow 48 business hours for review; redeem by Dec 4.
- Judging is five equal criteria at 20% each: Potential Impact, Technological Implementation, Design, Innovation/Idea, Presentation. Winners announced ~Feb 3, 2027.
- Teams up to 3. Will is solo unless he adds someone.

## Build plan (10 days: Nov 25 – Dec 4)

| Days | Work |
|---|---|
| Nov 25 (Day 1) | Register on Devpost. Reinstall Kiro IDE + CLI on Will's PC (checked Nov 24 — not installed). Request credits (form closes Dec 1). Scaffold repo + `/.kiro`. **Verify the Crew app repo format against kiro.dev docs** — if Crew packaging is awkward, fallback is a standard Kiro-built app with the same harness. Replicate the published benchmark (8,775 vs 114,737) to confirm the harness measures honestly. |
| Nov 26–27 (Days 2–3) | Write the spec (requirements → design → tasks, approved at each step). Harness v1: one task, two stacks, token counting + correctness check. |
| Nov 28–30 (Days 4–6) | Dashboard/receipt view. All 3–4 scenarios incl. Session Stitch. Hooks + regression benchmark. |
| Dec 1–2 (Days 7–8) | Hardening: full runs, failure recovery, the Glazyr-loses case verified live. Blog post + social post (bonus lanes). |
| Dec 3 (Day 9) | Record the video (<3 min). Draft the submission + Kiro write-up. |
| Dec 4 (Day 10) | Submit by 4:00 PM CT. Buffer for anything that slipped. |

## Cuts (explicit)

- **No new Glazyr features.** 0.3.3 as-is. Mieruka consumes Glazyr; it doesn't extend it.
- **Frankenstein only.** No Skeleton Crew, no Costume Contest side-quests.
- **No paid anything.** Free Kiro credits (4,000), free tiers only.
- **Agentware decision point Nov 27:** Agentware's 72h window (Nov 27–30) requires all code written inside it, so Mieruka code can't be reused there. Run Agentware only if Kiroween is on track by Nov 27; otherwise cut it cleanly.

## Risks

- **"Rigged benchmark" attack.** Mitigated in the product itself: published harness, constant task/model/site, success + latency beside tokens, a documented losing case. This is the #1 risk and the design answers it.
- **Crew app format is the one unverified piece.** Day 1 verification, with the IDE-built fallback ready.
- **Kiro is a new tool for Will, and not on Glazyr's 8-client gauntlet list.** Run the gauntlet against Kiro IDE/CLI/Crew early (Claude's flag) — if Kiro can't drive Glazyr cleanly, that must surface on day 1, not day 8.
- **December stack.** MSP film window opens Nov 30, MSP submits Dec 10, Attribution runs Dec 11–13. Kiroween is the priority until Dec 4; the MSP film day slips a few days if it must.

## Links

- Devpost: https://kiroween.devpost.com/
- Rules: https://kiroween.devpost.com/rules
- Kiro docs: https://kiro.dev/docs/
- Glazyr: https://glazyr.com/ (npm `@glazyr/mcp@0.3.3`, registry `io.github.mcpmessenger/glazyr`)
- Benchmark report: https://github.com/mcpmessenger/glazyr-mcp/blob/main/benchmarks/comparison-2026-11-21.md
