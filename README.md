# Mieruka

Mieruka (見える化, "making visible") — a live benchmark lab that scores browser-agent token efficiency as **tokens per correctly completed task**, running the same real browser tasks through three stacks: Glazyr, Playwright MCP, and raw CDP.

Built for [Kiroween 2026](https://kiroween.devpost.com/) (Devpost, $100,000+ prize pool), a Kiro hackathon. The entry is a Kiro Crew app, built spec-first in Kiro.

- Glazyr: https://glazyr.com/ — the local-first MCP browser (free, no account, no telemetry)
- Kiroween: https://kiroween.devpost.com/
- Kiro: https://kiro.dev/

## Concept

Token savings is the product, not a footnote. The same task runs through different browser stacks; the receipt shows what each stack cost in tokens, whether the task actually succeeded, and how long it took. Playwright MCP is the headline baseline (the standard browser server a Kiro user would install); raw CDP is the no-tooling floor.

See `docs/kiroween-mieruka-concept-2026-11-24.md` for the full concept brief and `docs/mieruka-requirements-draft-2026-11-24.md` for the requirements draft that seeds the Kiro spec.

## Quick start (Windows + WSL)

Prerequisites:

- Node.js 20 or newer.
- WSL with a distro named `glazyr-internal` that has `@glazyr/mcp@0.3.3` installed at `/root/glazyr-mcp` (Glazyr runs on Linux/WSL only). This matches `.kiro/settings/mcp.json`.
- Internet access. The scenarios use `httpbin.org` and `en.wikipedia.org`.

```powershell
git clone <this repo> mieruka
cd mieruka
npm ci
npx --yes @playwright/mcp@latest install-browser chrome-for-testing   # browser for the Playwright MCP adapter
npx --yes playwright install chromium                                 # Chromium for the raw CDP adapter
npm test                                                              # unit tests + live adapter smoke tests
```

Run a benchmark (all three stacks, same task and model):

```powershell
node harness/index.js --scenario s1        # s1 | s2 | s3 | s4
node harness/reporter.js --run-id <RUN_ID printed by the run>
```

Add new runs to the dashboard and start it:

```powershell
npm run seed    # merges every complete run in harness/results/ into app/state/runs.json (passes and failures)
npm start       # http://localhost:3000  (Run / Receipt / Trace / History / About)
```

Runs started from the dashboard's Run page, or from the Trace page's rerun button, are recorded automatically.

Regression check (also run by the Kiro hook in `.kiro/hooks/regression-benchmark.json` when a file under `harness/adapters/` is saved):

```powershell
node harness/index.js --scenario s1 --regression-check   # exits 1 if any stack is >10% above harness/baselines.json
```

## Soak loop (diagnostics)

`harness/diagnostics/soak.mjs` runs S1 and S2 repeatedly to catch the intermittent Glazyr failure. Every run is logged with the response start of each action, `isError`, `glazyr_status` and the browser's page targets. Start it detached; it keeps running after the terminal and Kiro are closed:

```powershell
powershell -ExecutionPolicy Bypass -File harness\diagnostics\start-soak.ps1 -Checkout <clean clone> -Runs 300
```

All benchmark runs share one machine-wide lock, so the soak never overlaps another run. **Before filming, pause it.** Create `%LOCALAPPDATA%\mieruka-soak\PAUSE` and wait for `current-status.txt` to say `paused`; delete the file afterwards. Create `STOP` in the same folder to end it. Logs go to `%LOCALAPPDATA%\mieruka-soak\<session>\`.

## Continuous integration

`.github/workflows/regression.yml` runs on every push and pull request: `npm ci`, the browser installs, `npm test`, and the S1 regression check. The build fails if a test fails, if any stack fails S1's correctness check, or if any stack's S1 tokens are more than 10% above `harness/baselines.json`.

The Kiro hook runs the same check on save, but a Kiro `PostFileSave` hook that exits non-zero fails silently. The workflow is what actually fails a build.

The workflow needs a **self-hosted Windows runner** with the label `glazyr`, on a machine that meets the Quick start prerequisites. GitHub-hosted runners don't have the `glazyr-internal` WSL distro that the Glazyr adapter launches through `wsl.exe`.

## Dependencies

| Package | Version | License | Role |
|---------|---------|---------|------|
| `@glazyr/mcp` | `0.3.3` | MIT | Glazyr browser-agent MCP server — consumed as-is, no modifications |
| `@playwright/mcp` | `latest` | Apache-2.0 | Playwright MCP server — headline baseline adapter |
| `tiktoken` | `latest` | MIT | Token counting for the raw CDP adapter (no MCP usage metadata available) |

Glazyr (`@glazyr/mcp@0.3.3`, MIT) is a pre-existing dependency. No new Glazyr features are part of this project.
