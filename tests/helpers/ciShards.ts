/**
 * Every shard a ci.yml matrix has. Since 2026-12-28 a pull request starts as many as its tests fill
 * (scripts/ci/affected-tests.mjs), and all of them when they all run: `fromJSON(planned || '[1,2,3]')`.
 */
export const allShards = (shard: unknown): number[] =>
  Array.isArray(shard)
    ? shard
    : JSON.parse(
        /^\$\{\{ fromJSON\([\w.]+ \|\| '(\[[\d,]+\])'\) \}\}$/.exec(String(shard))?.[1] ?? 'null'
      );

/**
 * The name a job of ci.yml reports when it is not standing aside for a simple change (2026-12-31): the plain text, or
 * the last answer of the expression. tests/a-simple-change-waits-for-few-machines.law.test.ts runs the whole expression.
 */
export const checkName = (name: string): string =>
  /\|\| (?:format\()?'([^']+)'[^']*(?:'[^']*'[^']*)*\}\}$/.exec(name)?.[1] ?? name;

/**
 * The clause every job on `always()` carries since 2027-01-01: the cancelled run of a draft takes no machine to
 * report. tests/a-finished-run-never-waits-for-a-draft-run.law.test.ts holds it; `admission` is the rest of an `if`.
 */
export const DRAFT_RUN_STOPS =
  "!(cancelled() && github.event.pull_request.draft && needs.changes.outputs.draft != 'false')";
export const admission = (condition: unknown): string =>
  String(condition ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(` && ${DRAFT_RUN_STOPS}`, '');
