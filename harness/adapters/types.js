/**
 * @typedef {'glazyr' | 'playwright' | 'cdp'} StackName
 */

/**
 * One tool call or CDP roundtrip recorded by counter.js.
 *
 * @typedef {Object} ActionRecord
 * @property {number} seq         - 1-based sequence number within the run
 * @property {string} tool        - tool name (MCP tool name or CDP method)
 * @property {number} tokensIn    - input tokens for this action
 * @property {number} tokensOut   - output tokens for this action
 * @property {number} durationMs  - wall-clock time for this action in ms
 */

/**
 * Full result for one adapter completing one scenario.
 * `success` is written by verifier.js after the run; it defaults to false.
 * `runId` is injected by the orchestrator before writing to disk.
 *
 * @typedef {Object} AdapterResult
 * @property {string}    runId            - uuid shared by all three stacks in one run
 * @property {StackName} stack
 * @property {number}    tokensIn
 * @property {number}    tokensOut
 * @property {number}    tokensTotal      - tokensIn + tokensOut
 * @property {ActionRecord[]} actions     - per-action log (raw trace)
 * @property {boolean}   success          - set by verifier; default false
 * @property {number}    latencyMs        - wall-clock ms from first action to last
 * @property {string}    scenarioId       - e.g. "s1"
 */

export {};
