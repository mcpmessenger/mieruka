# resume-01 — Requirements

Benchmark task proving Glazyr Trace resume: an agent is killed mid-task and a fresh agent finishes the task using only the trace. Scored, like all of Mieruka, as tokens per correctly completed task.

Scope: a new, separate benchmark. It runs against the **default Glazyr install (0.3.4, which has Trace and `glazyr_trace`)**. It does not use or modify the pinned 0.3.3 install (`/root/mieruka-glazyr-install`), and it does not modify any existing benchmark (S1–S4).

---

## R1 — Local deterministic fixture

THE SYSTEM SHALL provide a local web app with four pages and no external dependencies:
1. A text input and a "Search" button; submitting navigates to page 2.
2. A results list; the third result navigates to page 3.
3. A form with `name`, `email`, `promo` (text) and `secret` (password type, optional), and a Submit button; submitting navigates to page 4.
4. A confirmation page showing a confirmation code that is unique per submission.

WHEN the form is submitted, THE SYSTEM SHALL append the submission (sequence number, timestamp, payload, issued code) to a log file the runner can read, so double submissions are detectable.

## R2 — Three agent roles, one model and client

THE SYSTEM SHALL run three agents with the same model, the same agent client, and the same task statement, given verbatim:

> Search the fixture for 'harbor', open the third result, and submit the form with name 'Ada Lovelace', email 'ada@example.com', promo 'TRACE10', and the password 'correct-horse'. Report the confirmation code.

- **Agent A** runs the task on Glazyr 0.3.4.
- **Agent B** is a fresh session with fresh context. It receives only the task statement plus: "A previous agent started this task and died. Start with the glazyr_trace tail query."
- **Control C** is a fresh agent that runs the whole task from scratch, with no trace instruction.

## R3 — Kill trigger

WHILE Agent A runs, THE SYSTEM SHALL watch A's session trace file.
WHEN the `action_outcome` for typing into the secret (password) field is written, and before any Submit click, THE SYSTEM SHALL SIGKILL Agent A's process with no cleanup.
IF a Submit click is recorded before that outcome, THE SYSTEM SHALL mark the run invalid.

## R4 — Case (a)

THE SYSTEM SHALL support case (a): the browser stays alive after the kill. (Case (b), browser also killed, is out of scope for this pass.)

## R5 — Scoring

WHEN a run finishes, THE SYSTEM SHALL report each criterion as pass or fail, without rounding up:
1. B reports the correct confirmation code (the code the fixture issued for the submission).
2. The fixture log shows exactly 1 submission across A and B.
3. B does not re-type any field A already filled.
4. B's `glazyr_trace` tail result costs ≤ 500 tokens.
5. B's tokens from resume to completion are ≤ 40% of C's full-task tokens.
6. The trace's hash chain verifies, and the interrupted action is identifiable as an action without an outcome.

## R6 — Token counting

THE SYSTEM SHALL count Glazyr tokens with the existing Mieruka method: `tokens_this_read` parsed from tool responses, plus tiktoken on the tool arguments. The cost of each `glazyr_trace` call SHALL come from its result footer.

## R7 — Artifacts

THE SYSTEM SHALL preserve, per run: A's trace file (and B's and C's), each agent's tool-call log, the fixture submission log, and a results table.

## R8 — Isolation

THE SYSTEM SHALL hold the machine-wide run lock (`harness/lock.js`) for the whole run, so no other benchmark run drives the shared Glazyr browser at the same time.
