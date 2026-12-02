/**
 * scenarios.js — verb-level scenarios for registry runs.
 *
 * A scenario here uses only the six canonical verbs (navigate, read, click, type,
 * submit, extract) and never names a stack's tool. It fills the same `ctx` the
 * legacy scenarios fill, so the existing verifier (harness/verifier.js) scores it
 * with the same correctness checks.
 *
 * S1 and S4 are available. S2 needs Glazyr's out-of-band page-settle wait and S3
 * kills processes; neither can be said in six verbs.
 */

import { TARGET_URL as S1_URL, EXPECTED_FACT as S1_FACT } from '../scenarios/s1.js';
import { TARGET_URL as S4_URL, EXPECTED_TEXT as S4_TEXT } from '../scenarios/s4.js';
import { detectSubmitSuccess } from '../scenarios/httpbin.js';
import { escapeRegExp } from './template.js';

// Fields are named the way a user sees them: by their accessible name (the label on the page),
// never by a DOM attribute. Every stack can resolve a label; not every stack sees DOM attributes.
// Values are the same as harness/scenarios/s1.js (a test keeps them in step); S1_LEGACY_FIELD maps
// each label to the form field the legacy script fills, for that test only.
export const S1_FORM_VALUES = {
  'Customer name': 'Mieruka',
  'Telephone': '555-0100',
  'E-mail address': 'test@mieruka.dev',
  'Delivery instructions': 's1-batch4',
};
export const S1_LEGACY_FIELD = {
  'Customer name': 'custname',
  'Telephone': 'custtel',
  'E-mail address': 'custemail',
  'Delivery instructions': 'comments',
};

export const VERB_SCENARIOS = {
  s1: {
    id: 's1',
    title: 'JS-heavy find-a-fact + form submit',
    async run(v, ctx) {
      ctx.expectedFact = S1_FACT;
      await v.navigate(S1_URL);
      await v.read();
      ctx.extractedFact = await v.extract('fact', { pattern: new RegExp(escapeRegExp(S1_FACT)) });
      for (const [field, value] of Object.entries(S1_FORM_VALUES)) await v.type(field, value);
      await v.submit();
      // Some servers return the new page from the click, others only say it navigated.
      // Read again only if the submit response does not already show the confirmation.
      let status = detectSubmitSuccess(v.lastResponse);
      if (status !== 'ok') { await v.read(); status = detectSubmitSuccess(v.lastResponse); }
      ctx.formSubmitStatus = status;
    },
  },

  s4: {
    id: 's4',
    title: 'Plain-text extraction',
    async run(v, ctx) {
      ctx.expectedText = S4_TEXT;
      await v.navigate(S4_URL);
      await v.read();
      // The line of the stack's own read output that holds the lead sentence. If the stack's
      // read does not contain it, this is empty and the verifier fails the run.
      ctx.extractedText = await v.extract('lead', { pattern: new RegExp(`[^\\n]{0,120}${escapeRegExp(S4_TEXT)}[^\\n]{0,300}`, 'i') });
    },
  },
};

export const UNSUPPORTED_SCENARIOS = {
  s2: 'S2 is not available to registry runs: it needs a page-settle wait that is not one of the six verbs',
  s3: 'S3 is not available to registry runs: it kills and restarts the stack process, which is not one of the six verbs',
};

export function scenarioProblem(scenarioId) {
  if (VERB_SCENARIOS[scenarioId]) return null;
  return UNSUPPORTED_SCENARIOS[scenarioId] ?? `unknown scenario "${scenarioId}" (available: ${Object.keys(VERB_SCENARIOS).join(', ')})`;
}
