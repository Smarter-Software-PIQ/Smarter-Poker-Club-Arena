/**
 * EVERY CHILD A TEST STARTS INHERITS A NAMED LOCALE (2026-12-18).
 *
 * PostgreSQL 17 on macOS refuses to start when the environment names no
 * locale: the postmaster's own setlocale() pulls in CoreFoundation, which
 * starts a thread, and the postmaster stops with
 *
 *   FATAL:  postmaster became multithreaded during startup
 *   HINT:  Set the LC_ALL environment variable to a valid locale.
 *
 * A Terminal window sets LANG, so a developer never sees it. An agent's shell
 * (host_terminal, a detached screen, launchd) sets neither LANG nor LC_ALL, and
 * on 2026-12-18 a full local run lost nine native-PostgreSQL files that way
 * (bankrollChallengeHandPath, bankrollChallenge45DayAndChipDumping,
 * definerExposureCopyClean20261206, mttBranding, observedHandPrivacy,
 * bountyRecoveryLaneContention, lightningUndealableDwell, dr-posture's
 * eviction-invariants suite) with nothing wrong in the code under test.
 * LC_CTYPE alone (what an ssh session carries) does not satisfy it; LANG does.
 *
 * tests/setup.ts applies this once per worker, so every pg_ctl, psql and
 * Python harness a test spawns inherits it. A locale the caller already
 * named is never replaced. Law: tests/a-test-child-always-has-a-locale.law.test.ts
 */
export function childLocale(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): { LANG: string } | null {
  if (env.LC_ALL || env.LANG) return null;
  return { LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' };
}
