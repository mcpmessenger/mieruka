# Mieruka

Mieruka (見える化, "making visible") — a live benchmark lab that scores browser-agent token efficiency as **tokens per correctly completed task**, running the same real browser tasks through three stacks: Glazyr, Playwright MCP, and raw CDP.

Built for [Kiroween 2026](https://kiroween.devpost.com/) (Devpost, $100,000+ prize pool), a Kiro hackathon. The entry is a Kiro Crew app, built spec-first in Kiro.

- Glazyr: https://glazyr.com/ — the local-first MCP browser (free, no account, no telemetry)
- Kiroween: https://kiroween.devpost.com/
- Kiro: https://kiro.dev/

## Concept

Token savings is the product, not a footnote. The same task runs through different browser stacks; the receipt shows what each stack cost in tokens, whether the task actually succeeded, and how long it took. Playwright MCP is the headline baseline (the standard browser server a Kiro user would install); raw CDP is the no-tooling floor.

See `docs/kiroween-mieruka-concept-2026-11-24.md` for the full concept brief and `docs/mieruka-requirements-draft-2026-11-24.md` for the requirements draft that seeds the Kiro spec.

## Dependencies

| Package | Version | License | Role |
|---------|---------|---------|------|
| `@glazyr/mcp` | `0.3.3` | MIT | Glazyr browser-agent MCP server — consumed as-is, no modifications |
| `@playwright/mcp` | `latest` | Apache-2.0 | Playwright MCP server — headline baseline adapter |
| `tiktoken` | `latest` | MIT | Token counting for the raw CDP adapter (no MCP usage metadata available) |

Glazyr (`@glazyr/mcp@0.3.3`, MIT) is a pre-existing dependency. No new Glazyr features are part of this project.
