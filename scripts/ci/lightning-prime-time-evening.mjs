/**
 * A LIGHTNING PRIME-TIME EVENING, PLAYED ON PRODUCTION'S SCHEMA (2026-12-18).
 *
 * Why. On 2026-12-18 #13646 (Lightning prime time, 20261218031113) was proven
 * while the ruled Lightning games converted at five players; #13648 (reissued
 * as 20261218102917) installed thirteen minutes later and moved the
 * conversion line to eighteen, so the owner's ruling (15+ players on 2+
 * tables, 17:00-23:00 Chicago, Dan 2026-12-17 20:49) could not be met. Each
 * file proved itself; nothing played the evening against the two together.
 *
 * What. For every row of public.cash_lightning_prime_time (captured read-only
 * from production with its game's configuration, scripts/ci/sql/
 * lightning-prime-time-rows.sql), one transaction on a throwaway copy of
 * production's schema, with every migration queued ahead installed, plays:
 *   - the empty floor one minute before the ramp: nothing active, no demand,
 *     the specification's ON line, no ring needed, the game not a target;
 *   - the ramp (starts_local - ramp_minutes): demand with nobody present, ON
 *     at the ruled floor with prime_time, a ring needed, the feeder door
 *     admissible, the game a target at target_players;
 *   - Horses seated table by table: live_eligible counts them, the conversion
 *     verdict turns on at the ruled floor with no person present, the ring is
 *     needed until target_players + one ring and not after, the unpaced Horse
 *     start (where installed) stops at its limit;
 *   - the conversion: in the pool the ring is needed below target_players and
 *     the pool is full at it, and nothing turns it off;
 *   - inside the window: the floor check is ok at min_players or more on two
 *     or more live tables and not one player below it;
 *   - after ends_local: back to normal, the specification's ON line, no
 *     demand, no ring, the pool turned off by its empty floor.
 * Plus the data rule #13648 made a CHECK: a ruled game can never be given a
 * conversion line at or below one table.
 *
 * The clock: every reader takes local time from the row's own tz, so each
 * step sets that row's tz to a fixed-offset POSIX zone whose local time is the
 * step's time. Nothing else about the row changes. The fixture rows are
 * written with session_replication_role = replica (the copy's triggers and
 * foreign keys need rows a schema-only copy does not hold); every CHECK
 * constraint still applies. Everything is rolled back.
 *
 * It reads no network and holds no credential.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The functions and constraints the evening reads. A pull request whose
 * migrations name any of them must pass the evening; tests/
 * a-lightning-prime-time-evening-is-played-before-merge.law.test.ts keeps this
 * list and the SQL in step.
 */
export const PRIME_TIME_PATHS = Object.freeze([
  'fn_cash_cluster_lightning_thresholds',
  'fn_cash_cluster_lightning_thresholds_probe',
  'fn_cash_cluster_human_demand',
  'fn_cash_cluster_lightning_state',
  'fn_cash_cluster_live_eligible',
  'fn_ca_lightning_pool_needs_ring',
  'fn_ca_horse_lightning_pool_full',
  'fn_ca_horse_lightning_pool_room',
  'fn_cash_hourly_feeder_admissible',
  'fn_cash_hourly_slot_plan',
  'fn_lightning_prime_time_',
  'fn_cash_prime_time_census',
  'fn_cash_horse_start_unpaced',
  'fn_cash_horse_start_limit',
  'fn_cash_game_create_impl_20260905',
  'cash_lightning_prime_time',
]);

/** Does a migration touch what the evening reads (a function above, or a CHECK on cash_games)? */
export function touchesPrimeTime(sql) {
  const s = String(sql);
  if (PRIME_TIME_PATHS.some((n) => s.includes(n))) return true;
  return /\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?cash_games\b[^;]*\b(?:constraint|check)\b/i.test(
    s
  );
}

/** A dollar tag absent from the text. */
function tagFor(text) {
  for (let n = 0; ; n++) if (!text.includes(`$pte_fx${n}$`)) return `pte_fx${n}`;
}

/**
 * The whole evening as one psql script. fixture: {prime_time: [...], games: [...]}.
 */
export function eveningSQL(fixture) {
  if (!fixture || !Array.isArray(fixture.prime_time) || !Array.isArray(fixture.games))
    throw new Error('fixture must be {prime_time: [...], games: [...]}');
  const json = JSON.stringify(fixture);
  const tag = tagFor(json);
  const body = readFileSync(join(ROOT, 'scripts/ci/sql/lightning-prime-time-evening.sql'), 'utf8');
  return `-- A Lightning prime-time evening (scripts/ci/lightning-prime-time-evening.mjs)
\\set ON_ERROR_STOP 1
SET client_min_messages = notice;
BEGIN;
CREATE TEMP TABLE pte_fixture ON COMMIT DROP AS SELECT $${tag}$${json}$${tag}$::jsonb AS j;
${body}
ROLLBACK;
`;
}

// CLI:
//   sql <fixture.json>                   the evening as one psql script
//   touches <migrations-dir> <changed>    exit 0 when a changed file touches the evening's paths
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'sql') {
    process.stdout.write(eveningSQL(JSON.parse(readFileSync(a, 'utf8'))));
  } else if (cmd === 'touches') {
    const names = readFileSync(b, 'utf8')
      .split('\n')
      .map((l) => l.trim().replace(/^supabase\/migrations\//, ''))
      .filter((n) => /^\d{14}_[a-z0-9_]+\.sql$/.test(n));
    const hits = names.filter((n) => {
      try {
        return touchesPrimeTime(readFileSync(join(a, n), 'utf8'));
      } catch {
        return false;
      }
    });
    for (const h of hits) console.log(h);
    process.exit(hits.length ? 0 : 1);
  } else {
    console.error(
      'usage: lightning-prime-time-evening.mjs sql <fixture.json> | touches <dir> <changed>'
    );
    process.exit(2);
  }
}
