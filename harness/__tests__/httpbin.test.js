/**
 * httpbin.test.js — submit-detection must not pass on the unsubmitted form page.
 * Fixtures are trimmed from real stack output captured during development.
 */

import { detectSubmitSuccess } from '../scenarios/httpbin.js';

// Unsubmitted form page, as each stack renders it
const GLAZYR_FORM = `# url: https://httpbin.org/forms/post
  form action='/post'
      [190] input INPUT_TEXT name='custname' val='Mieruka' label='Customer name:'`;
const PLAYWRIGHT_FORM = `### Page
- Page URL: https://httpbin.org/forms/post
      - textbox "Customer name:" [ref=e5]: Mieruka`;
const CDP_FORM = `Customer name:\nTelephone:\nE-mail address:\nSubmit order`;

// httpbin's echo after a real submit
const GLAZYR_POST = `# url: https://httpbin.org/post
  text '{ "args": {}, "form": { "comments": "s1", "custname": "Mieruka" } }'`;
const PLAYWRIGHT_POST = `- Page URL: https://httpbin.org/post
- generic [ref=f1e1]: "{ \\"args\\": {}, \\"form\\": { \\"custname\\": \\"Mieruka\\" } }"`;
const CDP_POST = `{\n  "args": {},\n  "form": {\n    "custname": "Mieruka"\n  }\n}`;

describe('detectSubmitSuccess', () => {
  test.each([
    ['glazyr', GLAZYR_FORM], ['playwright', PLAYWRIGHT_FORM], ['cdp', CDP_FORM],
  ])('unsubmitted form page is NOT a submit (%s)', (_s, text) => {
    expect(detectSubmitSuccess(text)).toBe('unknown');
  });

  test.each([
    ['glazyr', GLAZYR_POST], ['playwright', PLAYWRIGHT_POST], ['cdp', CDP_POST],
  ])('httpbin echo IS a submit (%s)', (_s, text) => {
    expect(detectSubmitSuccess(text)).toBe('ok');
  });

  test('handles empty and non-string input', () => {
    expect(detectSubmitSuccess('')).toBe('unknown');
    expect(detectSubmitSuccess(undefined)).toBe('unknown');
  });
});
