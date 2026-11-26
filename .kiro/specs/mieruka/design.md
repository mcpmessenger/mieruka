# Mieruka — Design

Satisfies: REQ-01 through REQ-09.

---

## 1. System overview

Mieruka is a Kiro Crew app. The harness is a Node.js process that the Runner agent drives. Three adapters — Glazyr, Playwright MCP, and raw CDP — each implement the same `Adapter` interface. The Verifier agent checks correctness after each run. The Reporter agent produces the receipt. The dashboard is the Crew UI layer over persistent app state.

```
┌─────────────────── Kiro Crew App ───────────────────┐
│                                                      │
│  Dashboard (app/)          Persistent app state      │
│       │                          │                   │
│  ┌────▼──────────────────────────▼────┐              │
│  │            Runner Agent            │              │
│  │  (.kiro/agents/runner.json)        │              │
│  └──┬──────────────┬──────────────┬──┘              │
│     │              │              │                  │
│  Glazyr MCP   Playwright MCP  Raw CDP                │
│  adapter      adapter         adapter                │
│     │              │              │                  │
│  ┌──▼──────────────▼──────────────▼──┐              │
│  │           Harness (harness/)       │              │
│  │  token counter · run recorder      │              │
│  └────────────────┬───────────────────┘              │
│                   │                                  │
│  ┌────────────────▼───────────────────┐              │
│  │  Verifier Agent                    │              │
│  │  (.kiro/agents/verifier.json)      │              │
│  └────────────────┬───────────────────┘              │
│                   │                                  │
│  ┌────────────────▼───────────────────┐              │
│  │  Reporter Agent                    │              │
│  │  (.kiro/agents/reporter.json)      │              │
│  └────────────────────────────────────┘              │
└──────────────────────────────────────────────────────┘
```

---

## 2. Repository layout

```
mieruka/
├── .kiro/
│   ├── specs/mieruka/          ← requirements.md, design.md, tasks.md
│   ├── steering/               ← product.md, tech.md, structure.md
│   ├── settings/mcp.json       ← Glazyr + Playwright MCP servers
│   ├── agents/
│   │   ├── runner.json
│   │   ├── verifier.json
│   │   └── reporter.json
│   └── hooks/
│       └── regression-benchmark.json
├── harness/
│   ├── index.js                ← orchestrator; runs all three adapters
│   ├── adapters/
│   │   ├── glazyr.js
│   │   ├── playwright.js
│   │   └── cdp.js
│   ├── scenarios/
│   │   ├── s1-find-and-submit.js
│   │   ├── s2-research-citations.js
│   │   ├── s3-session-stitch.js
│   │   └── s4-plain-text.js    ← the non-win scenario (REQ-06)
│   ├── verifier.js             ← deterministic correctness checks
│   ├── counter.js              ← token counting
│   └── results/                ← JSON run records (gitignored content, schema committed)
├── app/
│   ├── dashboard/              ← Crew dashboard pages
│   └── state/                  ← persistent app state schema
├── docs/
└── README.md
```

---

## 3. Adapter interface

Every adapter exports one async function:

```ts
interface AdapterResult {
  stack: "glazyr" | "playwright" | "cdp";
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;         // in + out
  actions: ActionRecord[];     // per-action token log (REQ-04)
  success: boolean;            // set by Verifier (REQ-02)
  latencyMs: number;
  scenarioId: string;
}

interface ActionRecord {
  seq: number;
  tool: string;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
}
```

The `counter.js` module wraps each MCP tool call and CDP roundtrip, counting tokens from the response metadata. For the raw CDP adapter, the full DOM string is passed as context on every step — this is intentional; it establishes the no-tooling floor.

---

## 4. Scenarios

| ID | File | Task | Correctness check |
|----|------|------|-------------------|
| S1 | `s1-find-and-submit.js` | Navigate a JS-heavy product page, find a specified fact, submit a contact form | Form submission confirmed + fact value matches expected string |
| S2 | `s2-research-citations.js` | Gather a 3-source answer from multiple pages | Answer contains ≥ 3 URLs matching expected domains; fact value correct |
| S3 | `s3-session-stitch.js` | Fill a multi-field form, kill the process, restart, verify same page/field state, complete submission | Resumed state matches pre-kill snapshot; form submits successfully |
| S4 | `s4-plain-text.js` | Extract a specific paragraph from a plain-text article page | Extracted text matches expected paragraph (Glazyr is not expected to win here) |

S4 is the REQ-06 honest non-win scenario. The dashboard renders all four scenarios in a fixed order; no reordering by outcome is permitted.

---

## 5. Token counting

Neither Glazyr nor Playwright MCP returns a `usage` field in their MCP response objects. Each adapter uses the method that accurately reflects what it serves to an agent:

- **Glazyr:** parses `tokens_this_read=N` from Glazyr's inline response text as `tokensOut` (Glazyr reports exactly what it served). `tokensIn` is counted via tiktoken `cl100k_base` on the serialised tool name + arguments.
- **Playwright MCP:** no token metadata in responses. Both `tokensIn` and `tokensOut` are counted via tiktoken `cl100k_base` — `tokensIn` on tool name + serialised args, `tokensOut` on the response text content.
- **Raw CDP:** no MCP layer. Each CDP roundtrip serialises the full DOM as context. Both request and response strings are counted via tiktoken `cl100k_base`.
- **Stored fields:** `tokensIn`, `tokensOut`, `tokensTotal`, plus per-action `ActionRecord` entries for the raw trace (REQ-04).
- **Disclosure:** the counting method used for each stack is noted on the About page.

---

## 6. Receipt calculation

The Reporter agent derives these values from `AdapterResult`:

| Field | Formula |
|-------|---------|
| Total tokens | `tokensTotal` |
| Tokens per correct task | `success ? tokensTotal : ∞` |
| Estimated cost (USD) | `tokensTotal × modelRate` (model rate loaded from config at run time) |
| Latency | `latencyMs` |
| Correctness | `success` |
| What the savings bought | `additionalTasks = floor((loserTokens - winnerTokens) / winnerTokens)`, expressed as "N more tasks at the same budget" |

`modelRate` is not hardcoded; it is read from `harness/config.json` so it can be updated without a code change.

---

## 7. Persistent app state

The Crew app writes run records to a JSON store under `app/state/`. Schema:

```json
{
  "runId": "string (uuid)",
  "startedAt": "ISO 8601",
  "scenarioId": "string",
  "model": "string",
  "results": [ /* AdapterResult × 3 */ ],
  "receipt": { /* Reporter output */ }
}
```

Runs accumulate; the dashboard shows the latest run per scenario and a history list. No run record is ever deleted by the system (the user may clear history manually).

---

## 8. Regression benchmark hook

**Trigger:** any file under `harness/adapters/` is saved.  
**Action:** `node harness/index.js --scenario s1 --regression-check`  
**Tolerance:** ±10 % on `tokensTotal`, applied to all three adapters (Glazyr, Playwright MCP, and raw CDP). A regression is defined as any adapter's `tokensTotal` increasing by more than 10 % above its baseline.  
**Baseline:** stored in `harness/baselines.json`, committed to the repo. Updated explicitly by running `node harness/index.js --update-baseline`.  
**Fail condition:** hook exits non-zero if the threshold is exceeded for any adapter; Kiro treats a non-zero hook exit as a build failure (REQ-08).

The 10 % tolerance absorbs minor non-determinism in MCP response sizes and network round-trips without masking genuine regressions from adapter changes. The baselines are S1 values measured from a live run of this harness. They are not the published three-task figures. Against those, the acceptance check is ordering only: on a fresh three-scenario run, Glazyr uses the fewest tokens and raw CDP the most.

---

## 9. Kiro agents

| Agent | File | MCP servers | Role |
|-------|------|-------------|------|
| Runner | `.kiro/agents/runner.json` | glazyr, playwright | Drives all three adapters for a given scenario; calls `harness/index.js` |
| Verifier | `.kiro/agents/verifier.json` | — | Runs deterministic correctness checks against `AdapterResult`; writes `success` field |
| Reporter | `.kiro/agents/reporter.json` | — | Reads run records; produces the receipt and "what the savings bought" line |

Each agent config references the MCP servers defined in `.kiro/settings/mcp.json`. The Runner agent is the only agent that needs browser access.

---

## 10. Dashboard pages (Crew app)

| Page | Content |
|------|---------|
| **Run** | Scenario selector, model selector, "Start run" button, live token counters per stack |
| **Receipt** | Itemized receipt for the latest (or selected) run; "what the savings bought" line prominent |
| **Trace** | Per-action token log for selected stack + run; one-click rerun button |
| **History** | All past runs, tabular, sortable by date / scenario / stack winner |
| **About** | Glazyr disclosure, harness source link, license, methodology note |

---

## 11. Honesty constraints (non-negotiable, from product steering)

- Scenario order on the dashboard is fixed (S1, S2, S3, S4). No reordering by outcome.
- S4 (plain-text extraction) is always rendered; suppressing it is a build failure (checked by the Verifier).
- The receipt always shows all three stacks; partial display is not permitted.
- Task, model, and site are shown on every receipt page.
