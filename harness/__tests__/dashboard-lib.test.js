/**
 * dashboard-lib.test.js — tests for the pure dashboard helpers in app/lib.js.
 */

import { parseRunId, latestRunPerScenario, hasGlazyrLoss } from '../../app/lib.js';

const UUID = '3bbc4df4-4af0-4305-84b8-a253c8437df1';

describe('parseRunId', () => {
  test('parses a RUN_ID line', () => {
    expect(parseRunId(`RUN_ID=${UUID}`)).toBe(UUID);
  });
  test('tolerates trailing whitespace/CR', () => {
    expect(parseRunId(`RUN_ID=${UUID}\r`)).toBe(UUID);
  });
  test('ignores other lines', () => {
    expect(parseRunId('  [glazyr] done — tokens:947')).toBeNull();
    expect(parseRunId('RUN_ID=not-a-uuid')).toBeNull();
    expect(parseRunId(`prefix RUN_ID=${UUID}`)).toBeNull();
  });
});

function run(scenarioId, startedAt, winner, glazyrSuccess = true) {
  return {
    scenarioId, startedAt,
    receipt: { winner, stacks: [{ stack: 'glazyr', success: glazyrSuccess }, { stack: 'playwright', success: true }] },
  };
}

describe('latestRunPerScenario', () => {
  test('picks the newest run per scenario, in fixed s1..s4 order', () => {
    const runs = [
      run('s4', '2026-01-02', 'glazyr'),
      run('s1', '2026-01-01', 'glazyr'),
      run('s1', '2026-01-03', 'playwright'),
      run('s2', '2026-01-01', 'glazyr'),
    ];
    const out = latestRunPerScenario(runs);
    expect(out.map(r => r.scenarioId)).toEqual(['s1', 's2', 's4']);
    expect(out[0].startedAt).toBe('2026-01-03');
  });
});

describe('hasGlazyrLoss', () => {
  test('false when Glazyr wins everywhere', () => {
    expect(hasGlazyrLoss([run('s1', 'a', 'glazyr'), run('s4', 'b', 'glazyr')])).toBe(false);
  });
  test('true when another stack wins a scenario', () => {
    expect(hasGlazyrLoss([run('s1', 'a', 'glazyr'), run('s4', 'b', 'playwright')])).toBe(true);
  });
  test('true when Glazyr fails the correctness check', () => {
    expect(hasGlazyrLoss([run('s1', 'a', 'playwright', false)])).toBe(true);
  });
  test('false for no runs', () => {
    expect(hasGlazyrLoss([])).toBe(false);
  });
});
