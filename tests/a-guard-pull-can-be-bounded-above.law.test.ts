/**
 * LAW: A GUARD PULL CAN BE BOUNDED ABOVE (PLO lead-27 worker pin31, 2026-12-26;
 * docs/horse-root-causes.d/a-guard-pull-read-every-hand-up-to-now.md).
 *
 * scripts/ops/horse-option-guard-replay.sh took --since only: every step read hand_history from there to NOW. A
 * look-back over development days (Nov 22 to Dec 21) run on Dec 26 would therefore also have read the hands of every
 * grading window that had opened since, which the lane may not read before the window's one grade. The only bounded
 * pulls were private copies (replayaudit24/pull.sh), since deleted.
 *
 * With --until <ISO> no step reads a hand created at or after the instant. This law runs the REAL script (--pull-only)
 * against a stub psql that records every statement it is sent, and holds:
 *   A  every statement that names hand_history carries `h.created_at < timestamptz '<until>'`, and no day after the
 *      instant's day is asked for;
 *   B  a whole-day cache file is neither read nor written for the day the instant falls in (a cached day is a whole
 *      day: it would hand back the hands after the instant);
 *   C  --until at or before --since is refused (64) before any read;
 *   D  in the source, every SQL string that names hand_history carries the bound, so a read added later cannot be
 *      left open above;
 *   E  horse-live-options-replay.sh hands --until to the pull.
 * On the script before this change --until is "unknown argument" (exit 64): A fails.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SH = join(ROOT, 'scripts/ops/horse-option-guard-replay.sh');
const SINCE = '2026-12-01T00:00:00Z';
const UNTIL = '2026-12-02T12:00:00Z';
const BOUND = `h.created_at < timestamptz '${UNTIL}'`;

/** A psql that records each -c statement and answers only what the pull cannot go on without. */
const STUB = `#!/bin/bash
sql=""; while [ $# -gt 0 ]; do if [ "$1" = "-c" ]; then printf '%s\\n----\\n' "$2" >> "$STUB_LOG"; sql="$sql $2"; shift 2; else shift; fi; done
case "$sql" in
  *engine_lifecycle_logs*) echo '["2026-11-20T00:00:00.000Z"]';;
  *ca_horse_style_switch*) echo '[]';;
  *ca_engine_runtime_settings*) echo '{"k":1}';;
  *memory_charts_gold*) echo '[{"k":1}]';;
  *"from tournaments t"*) echo '{}';;
  *"min(h.created_at)"*) echo '2026-11-25';;
esac
exit 0
`;

function pull(extra: string[], prepare?: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'until-'));
  const stub = join(dir, 'psql');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  prepare?.(dir);
  const r = spawnSync(
    'bash',
    [
      SH,
      '--option',
      'liveOptionsBase',
      '--since',
      SINCE,
      '--out',
      join(dir, 'out'),
      '--hist-days',
      '4',
      '--horse-only-days',
      '4',
      '--tournaments',
      '--all-games',
      '--pull-only',
      ...extra,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, GUARD_PSQL: stub, STUB_LOG: join(dir, 'sql.log') },
      timeout: 240_000,
    }
  );
  const log = existsSync(join(dir, 'sql.log')) ? readFileSync(join(dir, 'sql.log'), 'utf8') : '';
  const hands = log.split('\n----\n').filter((s) => /\bhand_history\b/.test(s));
  return { dir, r, log, hands };
}

describe('a guard pull can be bounded above', () => {
  it('A: with --until every read of hand_history stops before the instant and no later day is asked', () => {
    const { dir, r, hands } = pull(['--until', UNTIL]);
    try {
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(`until ${UNTIL}`);
      expect(r.stdout).toContain('pull only: done');
      // the history days (people and Horse-only), the bet-read days, the job, the records, the people of the job,
      // their first hand, the weekly HUD hands, the stored profiles, the full hands, the bounty events
      expect(hands.length).toBeGreaterThanOrEqual(20);
      const open = hands.filter((s) => !s.includes(BOUND));
      expect(open, open.join('\n----\n')).toEqual([]);
      const days = [...hands.join('\n').matchAll(/timestamptz '(\d{4}-\d\d-\d\d) 00:00\+00'/g)].map(
        (m) => m[1]
      );
      expect(days.length).toBeGreaterThan(0);
      // per-day reads end on the day the instant falls in; a weekly read may START earlier, never later
      expect(days.filter((d) => d > '2026-12-02')).toEqual([]);
      expect(days).toContain('2026-12-02');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('B: the whole-day cache is neither read nor written for the day the instant falls in', () => {
    const planted = gzipSync('{"id":"a-hand-after-the-instant"}\n');
    const dir2 = mkdtempSync(join(tmpdir(), 'until-cache-'));
    mkdirSync(join(dir2, 'hist-whole'), { recursive: true });
    mkdirSync(join(dir2, 'betread-whole'), { recursive: true });
    writeFileSync(join(dir2, 'hist-whole/h-2026-12-02.jsonl.gz'), planted);
    writeFileSync(join(dir2, 'hist-whole/h-2026-12-01.jsonl.gz'), planted);
    writeFileSync(join(dir2, 'betread-whole/p-2026-12-02.json'), '[{"id":"after"}]');
    const run = pull(['--until', UNTIL, '--cache', dir2]);
    try {
      expect(run.r.status, `${run.r.stdout}\n${run.r.stderr}`).toBe(0);
      const perDay = (day: string) =>
        run.hands.filter((s) => s.includes(`timestamptz '${day} 00:00+00' + interval '1 day'`));
      // Dec 1 is a whole day before the instant: its people history comes from the cache (no read of it)
      expect(
        perDay('2026-12-01').some((s) => s.includes('h.has_human and h.game_variant in'))
      ).toBe(false);
      // Dec 2 holds the instant: read from the database with the bound, people history and bet-read both
      const dec2 = perDay('2026-12-02');
      expect(dec2.length).toBeGreaterThanOrEqual(2);
      expect(dec2.every((s) => s.includes(BOUND))).toBe(true);
      // and the planted whole-day files were not overwritten by the partial day
      expect(readFileSync(join(dir2, 'hist-whole/h-2026-12-02.jsonl.gz')).equals(planted)).toBe(
        true
      );
      expect(readFileSync(join(dir2, 'betread-whole/p-2026-12-02.json'), 'utf8')).toBe(
        '[{"id":"after"}]'
      );
    } finally {
      rmSync(run.dir, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('C: --until at or before --since, or malformed, is refused before any read', () => {
    for (const bad of [SINCE, '2026-11-30T00:00:00Z', 'tomorrow']) {
      const { dir, r, log } = pull(['--until', bad]);
      try {
        expect(r.status, bad).toBe(64);
        expect(log, bad).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('D: in the source every SQL string that names hand_history carries the bound', () => {
    const sh = readFileSync(SH, 'utf8');
    expect(sh).toContain(`UB=" and h.created_at < timestamptz '$UNTIL'"`);
    const open: string[] = [];
    let n = 0;
    for (
      let at = sh.indexOf('hand_history h');
      at >= 0;
      at = sh.indexOf('hand_history h', at + 1)
    ) {
      if (sh.lastIndexOf('\n', at) >= 0 && /^\s*#/.test(sh.slice(sh.lastIndexOf('\n', at) + 1, at)))
        continue; // a comment line
      n++;
      // the SQL string ends at the next double quote that is not escaped
      let end = at;
      do end = sh.indexOf('"', end + 1);
      while (end > 0 && sh[end - 1] === '\\');
      // the read as it stands in the script, from the table's name to the end of its own SQL string
      const statement = sh.slice(at, end);
      if (!statement.includes('$UB')) open.push(statement);
    }
    expect(n).toBeGreaterThanOrEqual(10);
    expect(open, open.join('\n')).toEqual([]);
  });

  it('E: the weekly replay hands --until to the pull', () => {
    const live = readFileSync(join(ROOT, 'scripts/ops/horse-live-options-replay.sh'), 'utf8');
    expect(live).toContain('--until) UNTIL=$2; shift 2 ;;');
    expect(live).toMatch(
      /--pull-only \$\{CACHE:\+--cache \$CACHE\} \$\{UNTIL:\+--until "\$UNTIL"\}/
    );
  });
});
