/**
 * A read-only report's exit code says what the report found, and never looks like a crash (harden24, 2026-12-20).
 *
 * On Dec 20 the lane chain logged "exit 1" for horse-option-guard.mjs (an option was WATCH) and for
 * horse-exploit-report.mjs --by person (a window was flagged) while both had written complete reports; 1 is also the
 * code Node gives a script that dies of an uncaught error, so the lead read both as failures. The non-gate reports
 * now exit through scripts/ops/ops-report-exit-codes.mjs: 0 clean, 10 flags, 11 act, 12 incomplete, 64 / 70 / 76 no
 * report. Their CLI tests (horseExploitAlarmAndOptionGuard, horseExploitAlarmPricesFolds, horseOptionGuardV2) pin
 * 10 and 11 on real fixtures; this file pins the codes themselves.
 */
import { describe, expect, it } from 'vitest';
import {
  EXIT_CLEAN,
  EXIT_DB_UNREACHABLE,
  EXIT_FAILED,
  EXIT_REPORT_ACT,
  EXIT_REPORT_FLAGS,
  EXIT_REPORT_INCOMPLETE,
  EXIT_REPORT_TOO_FEW,
  EXIT_USAGE,
  reportExit,
  reportExitMeaning,
} from '../../scripts/ops/ops-report-exit-codes.mjs';

// Codes Node or a shell gives on its own: an uncaught error (1), a bad option (9), an unsettled top-level await
// (13), "could not execute" (126), "not found" (127), a signal (128 + n).
const NODE_OR_SHELL = [1, 2, 9, 13, 126, 127];

describe('a report exit says what the report found', () => {
  it('every code is distinct and none is a code Node or the shell gives by itself', () => {
    const codes = [
      EXIT_CLEAN,
      EXIT_REPORT_FLAGS,
      EXIT_REPORT_ACT,
      EXIT_REPORT_INCOMPLETE,
      EXIT_REPORT_TOO_FEW,
      EXIT_USAGE,
      EXIT_FAILED,
      EXIT_DB_UNREACHABLE,
    ];
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) {
      expect(NODE_OR_SHELL).not.toContain(c);
      expect(c).toBeLessThan(128);
    }
  });

  it('a written report takes the strongest of act > incomplete > flags > clean', () => {
    expect(reportExit({})).toBe(EXIT_CLEAN);
    expect(reportExit({ flags: true })).toBe(EXIT_REPORT_FLAGS);
    expect(reportExit({ flags: true, incomplete: true })).toBe(EXIT_REPORT_INCOMPLETE);
    expect(reportExit({ flags: true, incomplete: true, act: true })).toBe(EXIT_REPORT_ACT);
    expect(reportExit({ act: true })).toBe(EXIT_REPORT_ACT);
  });

  it('a chain can print what each code means, and an unknown code reads as a crash', () => {
    expect(reportExitMeaning(10)).toMatch(/report written: flags/);
    expect(reportExitMeaning(11)).toMatch(/says act/);
    expect(reportExitMeaning(1)).toMatch(/crash/);
  });
});
