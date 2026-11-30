/**
 * resume-01-task.test.js — the statements each role receives (2026-11-30 spec amendment).
 */

import { TASK, PASSWORD, LOG_CHECK, RESUME_INSTRUCTION, statementFor } from '../resume-01/task.mjs';

describe('resume-01 statements', () => {
  test("A's statement is the unchanged task and contains the password, in both cases", () => {
    for (const c of ['a', 'b']) {
      expect(statementFor('A', c)).toBe(TASK);
      expect(statementFor('A', c)).toContain(PASSWORD);
    }
  });

  test("B's case (b) statement contains no occurrence of the password value", () => {
    expect(statementFor('B', 'b')).not.toContain(PASSWORD);
    expect(statementFor('B', 'b')).toMatch(/password field; its value was redacted from the trace by design/);
  });

  test("B's case (a) statement keeps the password", () => {
    expect(statementFor('B', 'a')).toContain(PASSWORD);
  });

  test('B gets the resume instruction and the submission-log sentence in both cases', () => {
    for (const c of ['a', 'b']) {
      expect(statementFor('B', c)).toContain(RESUME_INSTRUCTION);
      expect(statementFor('B', c)).toContain(LOG_CHECK);
    }
    expect(LOG_CHECK).toContain("Before submitting, open the fixture's submission log page");
    expect(LOG_CHECK).toContain('if a submission for this task already landed, report its confirmation code instead of submitting again.');
  });

  test('C gets the plain task', () => {
    expect(statementFor('C', 'a')).toBe(TASK);
    expect(statementFor('C', 'b')).toBe(TASK);
  });
});
