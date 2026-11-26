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

## Other dependencies

| Package | Version | License | Role |
|---------|---------|---------|------|
| `@playwright/mcp` | latest | Apache-2.0 | Playwright MCP server — headline baseline |
| `tiktoken` | ^1.0.21 | MIT | Token counting (all three adapters) |
| `puppeteer-core` | ^25.19.0 | Apache-2.0 | CDP adapter — drives headless Chromium |
| `uuid` | ^11.1.0 | MIT | Run ID generation |
| `@modelcontextprotocol/sdk` | latest | MIT | MCP client for Glazyr and Playwright adapters |
