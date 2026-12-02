# Mieruka — tech steering

- Kiro Crew app: dashboard UI, agents, MCP servers, persistent app state.
- Harness (Node): runs a fixed task through each stack and counts every token served.
  - Glazyr MCP — the Kiroween fixture uses `@glazyr/mcp@0.3.3` via the WSL launcher (see `.kiro/settings/mcp.json`). Fresh editions use the latest published release (0.3.5 at the time of writing), and the version is named on every receipt.
  - Playwright MCP — `@playwright/mcp@latest --headless --browser chromium`; editions record the resolved version.
  - Raw CDP — direct Chrome DevTools Protocol driver, full DOM dumps (the no-tooling floor).
- The 0.3.3 pin applies to the Kiroween fixture only (`app/state/runs.json`). Fixture and edition results are separate datasets and are never merged.
- Glazyr is consumed as-is in every version. No new Glazyr features in this project.
- Scenarios name page elements in user-visible terms (labels, accessible names), never by DOM attributes.
- Correctness checks are deterministic (pass/fail per scenario), recorded beside tokens and latency.
