/**
 * LAW: NO CALENDAR TIME-BOMBS AGAINST RELATIVE `now()` WINDOWS IN TESTS
 * ═══════════════════════════════════════════════════════════════════════════
 * On 2026-12-19, `publish-club-arena.yml` (`client-tests (15)`) began failing
 * every client deploy (`50497181373`, `50497734960`, `50498778914`) because
 * `tests/unit/reportingFunctionsMustMove.pg.test.ts` had seeded hand facts at
 * hardcoded `'2026-11-19 07:15:00+00'` and then called
 * `public.ca_player_hand_grid_by_club(..., p_days => 30, ...)`, which filters
 * `f.played_at >= now() - make_interval(days => 30)`. Exactly 30 days later,
 * `kingsGrid` flipped from `'2'` to `'0'` with zero code change.
 *
 * Any PG test file under `tests/unit/*.pg.test.ts` that invokes a relative
 * `p_days` window RPC (`ca_player_hand_grid*`, `ca_player_class_hands*`,
 * `ca_player_ev_curve*`, `ca_player_stats_overview*`, `ca_player_hands_*`,
 * `ca_player_nemesis*`, `ca_player_rake_stats*`, `ca_player_stats_shared*`)
 * with a non-NULL `p_days` argument MUST NOT seed literal `2026-MM-DD` /
 * `2027-MM-DD` dates in `ca_hand_facts` or `hand_history`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const UNIT_DIR = join(__dirname, 'unit');

const RELATIVE_WINDOW_RPC_WITH_DAYS_RE =
  /\bca_player_(?:hand_grid|class_hands|ev_curve|stats_overview|hands_v2|hands_separated|nemesis|rake_stats|stats_shared)\w*\s*\([^)]*,\s*(?:[1-9]\d*)\s*,/;

const HARDCODED_FACT_DATE_RE =
  /INSERT\s+INTO\s+public\.(?:ca_hand_facts|hand_history)\b[\s\S]{0,600}?'202[5-9]-\d{2}-\d{2}[ T]\d{2}:\d{2}/i;

describe('LAW: tests invoking relative p_days RPCs never seed hardcoded calendar dates', () => {
  const pgTests = readdirSync(UNIT_DIR).filter((f) => f.endsWith('.pg.test.ts'));

  it('every unit/*.pg.test.ts calling a relative p_days player-stats RPC uses relative dates', () => {
    const offenders: string[] = [];
    for (const file of pgTests) {
      const src = readFileSync(join(UNIT_DIR, file), 'utf8');
      if (RELATIVE_WINDOW_RPC_WITH_DAYS_RE.test(src) && HARDCODED_FACT_DATE_RE.test(src)) {
        offenders.push(`tests/unit/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
