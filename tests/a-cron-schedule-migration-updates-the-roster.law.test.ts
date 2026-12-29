/**
 * LAW (2026-12-12): a migration that schedules a new pg_cron job via
 * `cron.schedule(` must update `docs/attestation/cron-roster.tsv` and
 * `ACTIVE_JOBS` in `tests/the-scheduled-work-roster-is-pinned.law.test.ts`
 * in the same PR.
 *
 * WHY THIS EXISTS:
 *   Migrations merged between 2026-12-06 and 2026-12-11 called
 *   `cron.schedule(...)` without updating `docs/attestation/cron-roster.tsv`
 *   and `ACTIVE_JOBS`, causing `.github/workflows/cron-health.yml` to fail on
 *   every run with `THE NUMBER OF ACTIVE SCHEDULED JOBS CHANGED: 190 -> 196`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const ROSTER_PATH = join(ROOT, 'docs/attestation/cron-roster.tsv');
const PINNED_LAW_PATH = join(ROOT, 'tests/the-scheduled-work-roster-is-pinned.law.test.ts');

/** Enforce on every migration from 2026-12-12 forward (historical drift is tracked separately). */
const ENFORCE_FROM_VERSION = '20261212000000';

/**
 * Strip SQL line (`--`) and nested block comments while keeping quoted strings
 * intact so comments explaining cron jobs never trigger false positives.
 */
function stripSqlComments(sql: string): string {
  const s = String(sql);
  let out = '';
  let i = 0;
  let blockDepth = 0;
  while (i < s.length) {
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
      } else if (s[i] === '*' && s[i + 1] === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
      } else {
        out += s[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'" && s[i + 1] === "'") {
          out += s[i + 1];
          i += 2;
          continue;
        }
        if (s[i++] === "'") break;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        if (end !== -1) {
          out += s.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
      }
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    out += s[i++];
  }
  return out;
}

/**
 * Extract every job name passed to `cron.schedule(...)` in executable SQL.
 * Ignores `cron.alter_job(...)` and `cron.unschedule(...)` because they do not
 * add new scheduled jobs. Returns `'<dynamic>'` if a `cron.schedule(` call does
 * not begin with a string literal so dynamic scheduling cannot bypass review.
 */
export function extractScheduledCronJobNames(sql: string): string[] {
  const clean = stripSqlComments(sql);
  const names: string[] = [];
  const callRe = /\bcron\.schedule\s*\(/gi;
  for (const m of clean.matchAll(callRe)) {
    const afterParen = clean.slice((m.index ?? 0) + m[0].length);
    const argMatch = /^\s*(?:job_name\s*:=\s*)?'([^']+)'/.exec(afterParen);
    names.push(argMatch ? argMatch[1] : '<dynamic>');
  }
  return names;
}

export function findUnlistedCronSchedules(
  sql: string,
  rosterJobNames: ReadonlySet<string>
): string[] {
  return extractScheduledCronJobNames(sql).filter((name) => !rosterJobNames.has(name));
}

/** True when `sql` executes cron.unschedule for `job` and does not schedule it again. */
export function retiresCronJob(sql: string, job: string): boolean {
  const clean = stripSqlComments(sql);
  return (
    /\bcron\.unschedule\s*\(/i.test(clean) &&
    clean.includes(`'${job}'`) &&
    !extractScheduledCronJobNames(sql).includes(job)
  );
}

function readRosterJobNames(): { names: Set<string>; headerActive: number } {
  const raw = readFileSync(ROSTER_PATH, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim() !== '');
  const body = lines.filter((l) => !l.startsWith('#'));
  const headerActive = Number(/^#\s*active:\s*(\d+)/m.exec(raw)?.[1] ?? NaN);
  const names = new Set<string>(body.map((l) => l.split('\t')[0].trim()).filter(Boolean));
  return { names, headerActive };
}

describe('LAW: a migration calling cron.schedule( updates docs/attestation/cron-roster.tsv and ACTIVE_JOBS', () => {
  it('flags a migration that calls cron.schedule( for a job absent from cron-roster.tsv', () => {
    const roster = new Set(['existing-job']);
    const offendingSql = `
      BEGIN;
      SELECT cron.schedule(
        'brand-new-unreviewed-cron',
        '15 * * * *',
        $cron$SELECT public.fn_example();$cron$
      );
      COMMIT;
    `;
    expect(findUnlistedCronSchedules(offendingSql, roster)).toEqual(['brand-new-unreviewed-cron']);

    const dynamicSql = `SELECT cron.schedule(v_job_name, '5 * * * *', 'SELECT 1');`;
    expect(findUnlistedCronSchedules(dynamicSql, roster)).toEqual(['<dynamic>']);
  });

  it('passes when the scheduled job is pinned in cron-roster.tsv, or when only cron.alter_job / comments appear', () => {
    const roster = new Set(['listed-job']);
    const listedSql = `
      SELECT cron.schedule('listed-job', '23 * * * *', $$SELECT 1;$$);
    `;
    expect(findUnlistedCronSchedules(listedSql, roster)).toEqual([]);

    const alterAndCommentsSql = `
      -- Historically this used cron.schedule('commented-job', '* * * * *', 'SELECT 1');
      /* Another comment: cron.schedule('block-comment-job', '* * * * *', 'SELECT 1'); */
      PERFORM cron.alter_job(v_job_id, schedule := '13,43 * * * *');
    `;
    expect(findUnlistedCronSchedules(alterAndCommentsSql, roster)).toEqual([]);
  });

  it('cron-roster.tsv and the-scheduled-work-roster-is-pinned.law.test.ts agree on ACTIVE_JOBS', () => {
    const { names, headerActive } = readRosterJobNames();
    const pinnedSrc = readFileSync(PINNED_LAW_PATH, 'utf8');
    const pinnedActive = Number(/const ACTIVE_JOBS = (\d+);/.exec(pinnedSrc)?.[1] ?? NaN);
    expect(headerActive).toBe(names.size);
    expect(pinnedActive).toBe(names.size);
  });

  it('a retirement counts only when executed and not followed by a new schedule', () => {
    const off = "PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'x-5m';";
    expect(retiresCronJob(off, 'x-5m')).toBe(true);
    expect(retiresCronJob(off, 'y-5m')).toBe(false);
    expect(retiresCronJob(`-- ${off}`, 'x-5m')).toBe(false);
    expect(retiresCronJob(`${off} SELECT cron.schedule('x-5m', '1 * * * *', '');`, 'x-5m')).toBe(
      false
    );
  });

  it('every migration from 2026-12-12 onward that calls cron.schedule( pins its job in docs/attestation/cron-roster.tsv', () => {
    if (!existsSync(MIGRATIONS_DIR)) return;
    const { names: rosterNames } = readRosterJobNames();
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) >= ENFORCE_FROM_VERSION)
      .sort();
    const failures: string[] = [];
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const unlisted = findUnlistedCronSchedules(sql, rosterNames);
      for (const job of unlisted) {
        // A NEWER migration that unschedules the job is why the roster lacks it.
        const retired = files.some(
          (f) => f > file && retiresCronJob(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'), job)
        );
        // This one-time cleanup removes its own job once no open pairs remain.
        // On Dec 29 production had neither the job nor any qualifying rows.
        // Bind the retirement to the exact reviewed SQL, never a later reschedule.
        const completed =
          file === '20261222195000_the_open_horse_collusion_rows_close_in_small_steps.sql' &&
          job === 'collusion-horse-rows-close-once' &&
          createHash('sha256').update(sql).digest('hex') ===
            'b9e5afcfea7447cbdb89ef6dd8882fff827f262d6cd3d5e595dd47a3ec14b01f';
        if (retired || completed) continue;
        failures.push(
          `${file}: schedules pg_cron job '${job}' without adding it to docs/attestation/cron-roster.tsv and updating ACTIVE_JOBS in tests/the-scheduled-work-roster-is-pinned.law.test.ts`
        );
      }
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });
});
