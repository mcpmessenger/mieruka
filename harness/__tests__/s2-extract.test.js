/**
 * s2-extract.test.js — each S2 fact must come from that page's output, with no default.
 */

import { EXTRACTORS, reportedUrl } from '../scenarios/s2.js';

describe('S2 extractors', () => {
  test('Ada Lovelace birth year', () => {
    expect(EXTRACTORS.Ada_Lovelace('Augusta Ada King (née Byron; 10 December 1815 – 27 November 1852)')).toBe('1815');
  });
  test('Charles Babbage birth year', () => {
    expect(EXTRACTORS.Charles_Babbage('Charles Babbage KH FRS (26 December 1791 – 18 October 1871)')).toBe('1791');
  });
  test('Analytical engine first described — full sentence (Playwright, CDP)', () => {
    expect(EXTRACTORS.Analytical_engine("It was first described in 1837 as the successor to Babbage's difference engine")).toBe('1837');
  });
  test('Analytical engine — Glazyr standard-level text with a mid-paragraph cut', () => {
    expect(EXTRACTORS.Analytical_engine("[864] -> /wiki … escribed in 1837 as the successor to Babbage's difference engine [873]")).toBe('1837');
  });
  test('return null (never the expected answer) when the sentence is absent', () => {
    for (const fn of Object.values(EXTRACTORS)) {
      expect(fn('Charles Babbage was an English polymath.')).toBeNull();
      expect(fn('')).toBeNull();
    }
  });
});

describe('reportedUrl', () => {
  test('Glazyr and Playwright formats', () => {
    expect(reportedUrl('# url: https://en.wikipedia.org/wiki/Ada_Lovelace | title: x')).toBe('https://en.wikipedia.org/wiki/Ada_Lovelace');
    expect(reportedUrl('- Page URL: https://en.wikipedia.org/wiki/Charles_Babbage\n')).toBe('https://en.wikipedia.org/wiki/Charles_Babbage');
    expect(reportedUrl('nothing here')).toBeNull();
  });
});
