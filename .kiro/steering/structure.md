# Mieruka — structure steering

Repo layout:
- `docs/` — concept brief (`kiroween-mieruka-concept-2026-11-24.md`) and requirements draft (`mieruka-requirements-draft-2026-11-24.md`).
- `.kiro/specs/mieruka/` — Kiro spec: `requirements.md`, `design.md`, `tasks.md` (generated from the requirements draft).
- `.kiro/steering/` — product, tech, and structure steering docs.
- `.kiro/settings/mcp.json` — MCP servers: Glazyr and Playwright.
- `.kiro/hooks/` — regression-benchmark hook (runs the benchmark when browser-adapter code changes).
- `.kiro/agents/` — Runner, Verifier, Reporter agents (JSON configs with `mcpServers`).
- `harness/` — the benchmark harness (Node), added during the build.
- `app/` — the Crew app dashboard, added during the build.
