# Mieruka — product steering

Mieruka (見える化, "making visible") is a live benchmark lab for browser-agent token efficiency. It runs the same real browser task through three stacks — Glazyr, Playwright MCP, and raw CDP — and scores tokens per correctly completed task.

Token savings is the product, not a footnote. The primary interface is token economics: what a task cost, whether it succeeded, and what the saved budget buys.

Honesty rules (non-negotiable):
- Publish the harness. Task, model, and site are held constant across stacks.
- Always show task success and latency beside token counts.
- Include at least one scenario where Glazyr does not win (plain text extraction wins simple article reading).
- Never cherry-pick a task or a run.
