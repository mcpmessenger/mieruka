# Mieruka — stack registry steering

Applies to the bring-your-own-stack feature (`.kiro/specs/byo-stack/`).

- Built-in stacks are **presets** of a stack registry (`app/state/stacks.json`). Presets are defined in code and cannot be edited or deleted through the API.
- Registry-run scenarios speak **six canonical verbs only**: `navigate`, `read`, `click`, `type`, `submit`, `extract`. A scenario never names a stack-specific tool; a stack's `toolMap` translates the verbs to its own tools with JSON argument templates.
- Adding a stack is **configuration, not code**. If a stack seems to need an adapter or an argument computed beyond a JSON template, stop and report it; do not add a per-stack code path. (`bind` rules, a regex capture over the last read, exist for id-addressed servers; a selector-addressed server must not need them.)
- **The existing benchmark does not move.** Do not edit the legacy adapters, scenarios, verifier, reporter, `harness/index.js`, `app/state/runs.json` or the `/api/run` flow for this feature. Built-in runs and the dashboard totals (Glazyr 52,790 / Playwright MCP 312,403 / raw CDP 3,885,586 in the committed fixture) stay as they are.
- **No secrets in files or the repo.** Headers reference an environment variable by NAME. Never write a token, key or password into `stacks.json`, a spec, a test fixture or a commit.
- **Fail only your own run.** A dead or hostile endpoint fails its run with a reason. Metadata and link-local addresses are rejected at registration and again at connect time.
- Registry runs are honest like every Mieruka run: same task, same model, token counts by the existing method, correctness by the existing verifier, failures reported as measured.
