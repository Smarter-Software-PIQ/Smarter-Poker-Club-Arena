/**
 * LAW: HEAVY HOURLY CRONS STAY STAGGERED FOR 2XL I/O HEADROOM (2026-12-15).
 *
 * `spin_unpaid_check` runs at :27 for ~3.5 minutes of storage I/O. Scheduling
 * `ca-ratchet-watch-hourly` at :29 collided directly with it and pushed user
 * reads past the 8s browser statement_timeout on Supabase 2XL. Similarly,
 * `ca-horse-exposure-watch-hourly` and `refresh-player-stats-hourly` both
 * fired at :17 alongside 3 other jobs, and `sp_prune_hand_history_10m` ran
 * every 30 seconds.
 *
 * This law pins their staggered slots in `docs/attestation/cron-roster.tsv` so
 * a future edit cannot quietly re-stack them onto :17 or :27-:29.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROSTER_PATH = resolve(process.cwd(), 'docs/attestation/cron-roster.tsv');

function loadCronMap(): Map<string, string> {
  const lines = readFileSync(ROSTER_PATH, 'utf8').split('\n');
  const map = new Map<string, string>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [name, schedule] = line.split('\t');
    if (name && schedule) map.set(name, schedule);
  }
  return map;
}

describe('heavy hourly crons stay staggered for 2XL I/O headroom', () => {
  it('keeps ca-ratchet-watch-hourly separated from spin_unpaid_check (:27) and :35 sweeps', () => {
    const crons = loadCronMap();
    expect(crons.get('spin_unpaid_check')).toBe('27 * * * *');
    expect(crons.get('ca-ratchet-watch-hourly')).toBe('32 * * * *');
  });

  it('keeps ca-horse-exposure-watch-hourly and refresh-player-stats-hourly off the :17 pileup', () => {
    const crons = loadCronMap();
    expect(crons.get('ca-horse-exposure-watch-hourly')).toBe('46 * * * *');
    expect(crons.get('refresh-player-stats-hourly')).toBe('51 * * * *');
  });

  it('keeps sp_prune_hand_history_10m at 1-minute cadence instead of 30 seconds', () => {
    const crons = loadCronMap();
    expect(crons.get('sp_prune_hand_history_10m')).toBe('* * * * *');
  });
});
