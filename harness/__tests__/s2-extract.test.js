/**
 * s2-extract.test.js — the S2 fact must come from the stack's output, with no default.
 */

import { extractBirthYear } from '../scenarios/s2.js';

describe('extractBirthYear', () => {
  test('reads the year from the article lead', () => {
    expect(extractBirthYear('Augusta Ada King (née Byron; 10 December 1815 – 27 November 1852)')).toBe('1815');
  });
  test('returns null (not the expected answer) when the date is absent', () => {
    expect(extractBirthYear('Charles Babbage was an English polymath.')).toBeNull();
    expect(extractBirthYear('')).toBeNull();
  });
});
