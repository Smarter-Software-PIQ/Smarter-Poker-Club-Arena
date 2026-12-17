/**
 * The hourly tracker names an installed migration with no file within the hour,
 * with the identity that applied it and the lane that owns it, before the
 * 24-hour pull-request grace runs out. Before 2026-12-17 the first anyone saw of
 * eighteen Commander and World Hub direct applies was every Club Arena pull
 * request failing, days later, with no applier named.
 * docs/changelog/2026-12-17-installed-migrations-recorded-and-drift-tracked.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applier,
  likelyOwner,
  render,
  TRACK_AFTER_HOURS,
  PR_GRACE_HOURS,
} from '../../scripts/ci/installed-migration-drift-issue.mjs';

const NOW = Date.UTC(2026, 11, 17, 15, 0, 0);
const gaps = {
  missing: [
    { version: '20261215022659', name: 'club_invite_chip_offers_claim_rpc_and_seed' },
    { version: '20261213042741', name: 'commander_seat_open_calls' },
    { version: '20261217143000', name: 'home_game_fresh' }, // 30 minutes old: in flight
    { version: 'manual', name: 'not_a_version' },
  ],
};
const ids = new Map([
  ['20261215022659', 'daniel@bekavactrading.com'],
  ['20261213042741', ''],
]);

describe('the installed-migration drift issue', () => {
  it('tracks every gap older than the hour, oldest first, and never one in flight', () => {
    const { tracked, title } = render(gaps, ids, NOW);
    expect(tracked.map((m: { version: string }) => m.version)).toEqual(['20261213042741', '20261215022659']);
    expect(title).toBe('Installed migrations with no file on any main (2)');
    expect(TRACK_AFTER_HOURS).toBe(1);
    expect(PR_GRACE_HOURS).toBe(24);
  });

  it('names the applying identity, the likely owner and the time left before PRs fail', () => {
    const { body } = render(gaps, ids, NOW);
    expect(body).toContain('Supabase management API (MCP apply_migration or dashboard) as daniel@bekavactrading.com');
    expect(body).toContain('direct database session');
    expect(body).toContain('Club Commander (Smarter-Poker/smarter-poker-commander)');
    expect(body).toContain('World Hub (Smarter-Poker/Smarter-Poker-World-Hub)');
    expect(body).toContain('**already failing**');
    expect(body).not.toContain('home_game_fresh');
    expect(body).not.toMatch(/\u2014/);
  });

  it('a clean report tracks nothing, and an unreadable one is refused, never read as clean', () => {
    expect(render({ missing: [] }, new Map(), NOW).tracked).toHaveLength(0);
    expect(() => render({} as never, new Map(), NOW)).toThrow(/missing/);
  });

  it('hints owners from the name only, and admits when it cannot', () => {
    expect(likelyOwner('expand_commander_tournament_types_for_template_library')).toMatch(/Commander/);
    expect(likelyOwner('trivia_pvp_season')).toMatch(/World Hub/);
    expect(likelyOwner('cash_tables_follow_the_owner_hours')).toBe('not inferable from the name');
    expect(applier(null)).toMatch(/direct database session/);
  });

  it('runs hourly inside Production Integrity Audit and owns one migration-drift issue', () => {
    const wf = readFileSync(join(__dirname, '../../.github/workflows/production-integrity-audit.yml'), 'utf8');
    const job = wf.slice(wf.indexOf('  installed_migrations_have_files:'));
    expect(job).toContain('node scripts/ci/check-applied-migrations-are-recorded.mjs --json');
    expect(job).toContain('node scripts/ci/installed-migration-drift-issue.mjs');
    expect(job).toContain('--label migration-drift');
    expect(job).toContain('[[ "$CODE" =~ ^[0-9]+$ ]]');
  });
});
