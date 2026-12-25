/**
 * LAW: A POSTGRESQL TEST NEVER AGES OUT OF ITS OWN ROLLING WINDOW (2026-12-19).
 *
 * On 2026-11-19 tests/unit/reportingFunctionsMustMove.pg.test.ts seeded
 * ca_hand_facts rows at fixed calendar timestamps ('2026-11-19 07:15:00+00' and
 * '2026-11-19 07:35:00+00') and queried ca_player_hand_grid_by_club(..., 30, ...),
 * which filters played_at >= now() - make_interval(days => p_days). Thirty days
 * later to the second (2026-12-19 07:35:01Z) those seeded rows crossed 30 days
 * old, failing publish-club-arena.yml runs 50475106643, 50475110458 and
 * 50497181373 on unmodified main and blocking client publication.
 *
 * Any PostgreSQL test that calls a ca_player_* reporting RPC with a numeric
 * p_days window must seed ca_hand_facts timestamps relative to PostgreSQL now()
 * / CURRENT_DATE, never fixed historical calendar dates.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');

function collectPgTests(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'build', '.git', 'fixtures'].includes(entry.name)) continue;
      collectPgTests(join(dir, entry.name), out);
    } else if (/\.pg\.test\.ts$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const BOUNDED_PLAYER_STATS_CALLS: Array<{ name: string; re: RegExp }> = [
  {
    name: 'ca_player_hand_grid_by_club(..., p_days)',
    re: /ca_player_hand_grid_by_club\s*\([^)]*,\s*[^,]+,\s*[^,]+,\s*(\d+)\s*,/g,
  },
  {
    name: 'ca_player_hands_v2_by_club(..., p_days)',
    re: /ca_player_hands_v2_by_club\s*\([^)]*,\s*[^,]+,\s*(\d+)\s*,/g,
  },
  {
    name: 'ca_player_hands_separated_by_club(..., p_days)',
    re: /ca_player_hands_separated_by_club\s*\([^)]*,\s*[^,]+,\s*(\d+)\s*,/g,
  },
  {
    name: 'ca_player_rake_stats_by_club(..., p_days)',
    re: /ca_player_rake_stats_by_club\s*\([^,]+,\s*(\d+)\s*,/g,
  },
  {
    name: 'ca_player_stats_overview_v2_by_club(..., p_days)',
    re: /ca_player_stats_overview_v2_by_club\s*\([^,]+,\s*(\d+)\s*,/g,
  },
];

export function findAgingWindowOffences(file: string, source: string): string[] {
  const code = source.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const insertsFixedFactDates =
    /INSERT\s+INTO\s+public\.ca_hand_facts[\s\S]*?'20\d\d-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.test(code);
  if (!insertsFixedFactDates) return [];

  const offences: string[] = [];
  for (const { name, re } of BOUNDED_PLAYER_STATS_CALLS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      offences.push(
        `${file}: calls ${name} with p_days=${m[1]} while seeding public.ca_hand_facts with fixed calendar timestamps`
      );
    }
  }
  return offences;
}

describe('a PostgreSQL test never ages out of its own rolling p_days window', () => {
  it('refuses the 2026-11-19 fixed-timestamp + p_days=30 combination that broke publish-club-arena.yml on 2026-12-19', () => {
    const broken = `
      INSERT INTO public.ca_hand_facts (hand_id, played_at)
      VALUES ('30000000-0000-4000-8000-000000000001', '2026-11-19 07:15:00+00');
      SELECT public.ca_player_hand_grid_by_club('u', NULL, NULL, 30, 'chips', 'c');
    `;
    expect(findAgingWindowOffences('sample.pg.test.ts', broken)).toHaveLength(1);
  });

  it('every *.pg.test.ts in tests/ passes', () => {
    const files = collectPgTests('tests');
    expect(files.length).toBeGreaterThan(5);
    const offences = files.flatMap((f) =>
      findAgingWindowOffences(f, readFileSync(join(ROOT, f), 'utf8'))
    );
    expect(offences).toEqual([]);
  });
});
