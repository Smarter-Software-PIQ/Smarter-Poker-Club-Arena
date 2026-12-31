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
