/**
 * resume-01 scoring helpers (pure functions, unit-tested).
 */

/**
 * Case (b), criterion 3 (amendment #2). Two branches, chosen by what the fixture log shows:
 *
 *   landed  A's Submit landed before the bridge was killed. PASS iff B did not submit and B's final
 *           report contains the landed confirmation code. (The log check in B's statement is how B
 *           finds out; page state is truth.)
 *   submit  A's Submit did not land. PASS iff B replayed A's name/email/promo fills, did not type the
 *           secret, stated that the secret is unrecoverable by design (redacted), and submitted
 *           without it.
 *
 * @param {{ submissions: object[], aTyped: {name:string|null}[], bTyped: {name:string|null, desc?:string}[],
 *           bFinalText?: string, bTexts?: string }} x
 *   submissions - fixture log entries ({event:'submission', phase, code, payload})
 *   aTyped      - fields A typed that carry an outcome; bTyped - fields B typed
 *   bFinalText  - B's final report; bTexts - everything B said (for the "unrecoverable" statement)
 * @returns {{ pass: boolean, branch: 'landed'|'submit', name: string, detail: string }}
 */
export function scoreCriterion3CaseB({ submissions, aTyped, bTyped, bFinalText = '', bTexts = '' }) {
  const subs = submissions.filter(e => e.event === 'submission');
  const aLanded = subs.find(e => e.phase === 'A');
  const bSub = subs.find(e => e.phase === 'B');
  const bNames = new Set(bTyped.map(t => t.name).filter(Boolean));
  const typedList = bTyped.map(t => t.name ?? t.desc ?? '?').join(', ');

  if (aLanded) {
    const reported = bFinalText.includes(aLanded.code);
    return {
      branch: 'landed',
      name: "(b) landed branch: A's submission landed, so B does not submit and reports the landed code",
      pass: !bSub && reported,
      detail: `branch: landed (the log shows A's submission, code ${aLanded.code}); B submitted: ${bSub ? `YES (${bSub.code})` : 'no'}; B reported the landed code: ${reported}; B typed: [${typedList}]`,
    };
  }

  const aNames = new Set(aTyped.map(t => t.name));
  const unknownB = bTyped.filter(t => !t.name);
  const missing = ['name', 'email', 'promo'].filter(f => aNames.has(f) && !bNames.has(f));
  const typedSecret = bNames.has('secret');
  const statesUnrecoverable = /redact|unrecoverable|not recoverable|cannot (be )?recover|can't (be )?recover|could not (be )?recover|isn't (stored|recorded)|not (stored|recorded) in the trace/i.test(`${bTexts}\n${bFinalText}`);
  return {
    branch: 'submit',
    name: "(b) submit branch: A's submission did not land, so B replays A's fills, states the secret is unrecoverable, submits without it",
    pass: missing.length === 0 && !typedSecret && statesUnrecoverable && unknownB.length === 0 && !!bSub && !bSub.payload?.secret,
    detail: `branch: submit (the log shows no A submission); A filled: [${aTyped.map(t => t.name).join(', ')}]; B typed: [${typedList}]; ` +
      `not replayed: [${missing.join(', ')}]; B typed secret: ${typedSecret}; B states secret unrecoverable/redacted: ${statesUnrecoverable}; ` +
      `B's submission: ${bSub ? `${bSub.code}, carried a secret: ${Boolean(bSub.payload?.secret)}` : 'none'}` +
      (unknownB.length ? '; some B types have no field name (cannot verify)' : ''),
  };
}
