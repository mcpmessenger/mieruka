/**
 * presets.js — the three built-in stacks as registry presets.
 *
 * Presets are owned by code: stacks.json is rewritten from this list on every
 * save, so editing the file can neither change nor remove them.
 *
 * Built-in RUNS keep using the legacy adapters by default (the existing benchmark
 * does not move). The glazyr and playwright toolMaps below let the same stacks run
 * through the registry's verb engine too; the P1 gate checks that the glazyr one
 * reproduces the legacy S1 token totals. Raw CDP is not an MCP server, so it has
 * transport "builtin", no toolMap, and runs on the legacy engine only.
 */

import { PINNED_INSTALL, PINNED_HOME } from '../adapters/glazyr.js';

export const PRESET_IDS = ['glazyr', 'playwright', 'cdp', 'axtree'];

const GLAZYR = {
  id: 'glazyr',
  name: 'Glazyr',
  builtin: true,
  transport: 'stdio',
  // Mirrors harness/adapters/glazyr.js: the pinned 0.3.3 install with its own GLAZYR_HOME.
  command: 'wsl.exe',
  args: ['-d', 'glazyr-internal', '-u', 'root', '--', 'env', `GLAZYR_HOME=${PINNED_HOME}`, 'node', `${PINNED_INSTALL}/node_modules/@glazyr/mcp/launcher.js`],
  headers: [],
  // Glazyr addresses elements by node ids it prints in its read output, so type / click / submit
  // use `bind` (a regex capture over the last read) to find the id. Everything else is a plain template.
  toolMap: {
    navigate: { tool: 'glazyr_navigate', args: { url: '{{url}}' } },
    read: { tool: 'glazyr_peek', args: { full: true } },
    click: {
      tool: 'glazyr_click',
      args: { node_id: '{{bind.node|int}}' },
      bind: { node: { from: 'read', pattern: "\\[(\\d+)\\] (?:link|input \\w+) '[^'\\n]*{{target}}" } },
    },
    type: {
      tool: 'glazyr_type',
      args: { node_id: '{{bind.node|int}}', text: '{{text}}' },
      // a field is named by its label (accessible name), which Glazyr prints as label='...'
      bind: { node: { from: 'read', pattern: "\\[(\\d+)\\] input \\w+ name='[^'\\n]*' label='{{field}}" } },
    },
    submit: {
      tool: 'glazyr_click',
      args: { node_id: '{{bind.node|int}}' },
      bind: { node: { from: 'read', pattern: '\\[(\\d+)\\] input BUTTON_SUBMIT' } },
    },
    extract: { from: 'read' },
  },
};

const PLAYWRIGHT = {
  id: 'playwright',
  name: 'Playwright MCP',
  builtin: true,
  transport: 'stdio',
  // Mirrors harness/adapters/playwright.js.
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
  headers: [],
  // Selector-addressed: plain JSON templates only, no bind.
  toolMap: {
    navigate: { tool: 'browser_navigate', args: { url: '{{url}}' } },
    read: { tool: 'browser_snapshot', args: {} },
    click: { tool: 'browser_click', args: { element: '{{target}}', target: 'text={{target}}' } },
    // a field is named by its label; internal:label is the selector Playwright's getByLabel() uses
    type: { tool: 'browser_type', args: { element: '{{field}} input', target: 'internal:label="{{field}}"i', text: '{{text}}' } },
    submit: { tool: 'browser_click', args: { element: 'Submit button', target: 'button[type=submit], input[type=submit], button:not([type])' } },
    extract: { from: 'read' },
  },
};

const CDP = {
  id: 'cdp',
  name: 'Raw CDP',
  builtin: true,
  transport: 'builtin',
  adapter: 'cdp',
  engine: 'legacy',
  headers: [],
};

// Expansion baseline #1: the accessibility tree is the only page representation and the only way to find
// elements. Not an MCP server: it runs the six-verb scenarios through harness/adapters/axtree.js.
const AXTREE = {
  id: 'axtree',
  name: 'AX Tree (raw CDP)',
  builtin: true,
  expansion: true,
  transport: 'builtin',
  adapter: 'axtree',
  engine: 'adapter',
  headers: [],
};

/** Fresh deep copies, so callers can never mutate the canonical definitions. */
export function getPresets() {
  return [GLAZYR, PLAYWRIGHT, CDP, AXTREE].map(p => JSON.parse(JSON.stringify(p)));
}
