// WHAT A READ-ONLY REPORT'S EXIT CODE MEANS (PLO lead-24 worker harden24, 2026-12-20).
//
// On Dec 20 the lane's daily chain logged "exit 1" for the option guard and the per-person exploit alarm while both
// had written complete reports: the guard exits 1 when an option is WATCH, the alarm when a person's window is
// flagged. But 1 is also what Node gives a script that dies of an uncaught error, so a chain (or a person) reading
// "exit 1" could not tell "the report found something" from "the tool crashed", and read both as a failure. These
// codes keep the two apart. A non-gate report (horse-option-guard.mjs, horse-exploit-report.mjs --by person) exits:
export const EXIT_CLEAN = 0; //        report written in full; it flags nothing
export const EXIT_REPORT_FLAGS = 10; // report written in full; it flags something to watch (guard WATCH; an UNCONFIRMED flagged window)
export const EXIT_REPORT_ACT = 11; //   report written in full; it says act (guard ROLLBACK-FLAG / ROLLBACK-CANDIDATE; a CONFIRMED window)
export const EXIT_REPORT_INCOMPLETE = 12; // report written, but a part of it could not be read (named in it and on stderr)
export const EXIT_REPORT_TOO_FEW = 14; // report written: too few rows to judge yet (run again later; nothing is wrong)
export const EXIT_USAGE = 64; //        bad arguments: nothing was read
export const EXIT_FAILED = 70; //       a read or the run failed: no report
export const EXIT_DB_UNREACHABLE = 76; // the database did not answer (tried 3 times): no report
// A --gate run keeps its own 0 / 1 / 2 (clean / finding / too few), which the nightly audit reads.

/** The exit of a written report: the strongest of act > incomplete > flags > clean. */
export function reportExit({ act = false, incomplete = false, flags = false } = {}) {
  if (act) return EXIT_REPORT_ACT;
  if (incomplete) return EXIT_REPORT_INCOMPLETE;
  if (flags) return EXIT_REPORT_FLAGS;
  return EXIT_CLEAN;
}

/** One line for a chain log: what an exit code of these reports means. */
export function reportExitMeaning(code) {
  return (
    {
      0: 'clean report',
      10: 'report written: flags to watch',
      11: 'report written: says act',
      12: 'report written, incomplete (a part could not be read)',
      14: 'report written: too few rows to judge yet',
      64: 'usage error: nothing read',
      70: 'FAILED: no report',
      76: 'database unreachable: no report',
    }[code] ?? `exit ${code}: not one of these reports' codes (a crash: no report can be trusted)`
  );
}
