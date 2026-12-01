# byo-stack — Tasks

Commits: one per package, pushed as each lands. Existing tests (103) stay green throughout.

- [ ] P0 Spec and steering note (this folder, `.kiro/steering/stack-registry.md`). Done when: committed and pushed before any code.
- [ ] P1 Registry and tool mapping: `stacks.json`, presets, template engine, connect, verbs, validation, verb scenarios S1/S4, `computeReceiptFor`, `registry-run.js`. GATE: Glazyr preset through the verb engine reproduces an existing S1 receipt with identical token totals.
- [ ] P2 Endpoints: POST/GET/DELETE `/api/stacks`, POST `/api/runs`, GET `/api/receipts/:id`; metadata block at registration and connect time; per-run timeout; failure isolation.
- [ ] P3 Dashboard: Stacks view, Run-page picker, receipt/trace fallback; dark theme exactly.
- [ ] P4 Proof: stock Playwright MCP over HTTP, config only, S1 and S4; tests for validation, metadata block, tool-map translation. GATE: stop if adapter code or computed arguments beyond JSON templates are needed.
- [ ] P5 README "Bring your own stack" with the P4 registration verbatim.
