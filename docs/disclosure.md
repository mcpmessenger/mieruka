# Mieruka — Dependency Disclosure

## Glazyr

| Field | Value |
|-------|-------|
| Package | `@glazyr/mcp` |
| Version | `0.3.3` |
| License | MIT |
| Source | https://glazyr.com/ |
| Role | Browser-agent MCP server — the Glazyr adapter in Mieruka connects to this server via the WSL launcher defined in `.kiro/settings/mcp.json`. |
| Modifications | None. Consumed as-is. No new Glazyr features are part of this project. |

This dependency is pre-existing. It is listed in `package.json` at the pinned version `0.3.3`.

## Token counting methodology

Neither Glazyr nor Playwright MCP returns standard `usage` fields in their MCP responses. Each adapter uses a disclosed counting method:

- **Glazyr**: parses `tokens_this_read=N` from Glazyr's inline response text as `tokensOut`; `tokensIn` is counted via tiktoken `cl100k_base` on the serialised tool name and arguments.
- **Playwright MCP**: tiktoken `cl100k_base` on tool name + serialised arguments (`tokensIn`) and response text content (`tokensOut`).
- **Raw CDP**: tiktoken `cl100k_base` on both the serialised CDP request and response strings (full DOM serialised on each step).

The counting method used for each stack is shown on the dashboard About page.

## Session Stitch (S3)

Phase 1 fills the form. Then, for Glazyr, the harness kills the agent's MCP server mid-task: it SIGKILLs this session's `launcher.js` process in WSL (`harness/adapters/glazyr-process.js`).

- **Identifying the launcher:** the harness compares the WSL launcher PIDs just before and just after connecting. If it can't identify exactly one new launcher, it refuses to kill anything, so the IDE's own Glazyr connection is never touched. S3 then fails for Glazyr.
- **Phase 2:** a new launcher is started. Glazyr's resident bridge and browser are not killed, and their PIDs are recorded before the kill, after it, and at resume.
- **What the check requires:** a confirmed kill, and form values read back from the page that match the pre-kill values.

Playwright MCP and raw CDP do a cold restart in phase 2: they navigate fresh and re-fill the form from the snapshot file.

## Page settling (S2)

Each stack must read a fully loaded page:

- **Playwright MCP:** `browser_navigate` waits for the load event.
- **Raw CDP:** `page.goto` waits for network idle (`networkidle2`).
- **Glazyr:** `glazyr_navigate` returns once the URL is confirmed, which can be before the page has loaded. Before the agent reads the page, the harness (`harness/adapters/glazyr-settle.js`) waits for `document.readyState === 'complete'`, then for the DOM element count to stay unchanged for 750 ms. It checks over a read-only CDP connection to Glazyr's resident browser (default `http://localhost:9224`, override with `GLAZYR_CDP_URL`).
  - The wait sends nothing through Glazyr's MCP server and serves nothing to the agent, so it costs zero tokens.
  - The wait time is included in Glazyr's latency.
  - Glazyr is not modified.

Measured effect on S2 (Glazyr tokens, three runs each): 13,950 to 49,115 without the wait; 45,661 to 46,379 with it.

## Other dependencies

| Package | Version | License | Role |
|---------|---------|---------|------|
| `@playwright/mcp` | latest | Apache-2.0 | Playwright MCP server — headline baseline |
| `tiktoken` | ^1.0.21 | MIT | Token counting (all three adapters) |
| `puppeteer-core` | ^25.19.0 | Apache-2.0 | CDP adapter — drives headless Chromium |
| `uuid` | ^11.1.0 | MIT | Run ID generation |
| `@modelcontextprotocol/sdk` | latest | MIT | MCP client for Glazyr and Playwright adapters |
