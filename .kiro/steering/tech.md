# Mieruka — tech steering

- Kiro Crew app: dashboard UI, agents, MCP servers, persistent app state.
- Harness (Node): runs a fixed task through three stacks and counts every token served.
  - Glazyr MCP — `@glazyr/mcp@0.3.3` via the WSL launcher (see `.kiro/settings/mcp.json`).
  - Playwright MCP — `@playwright/mcp@latest --headless --browser chromium`.
  - Raw CDP — direct Chrome DevTools Protocol driver, full DOM dumps (the no-tooling floor).
- Glazyr 0.3.3 is consumed as-is. No new Glazyr features in this project.
- Correctness checks are deterministic (pass/fail per scenario), recorded beside tokens and latency.
