/**
 * A LIGHTNING HORSE TOPS UP ONLY AT ITS OWN BOUNDARY (2026-12-18).
 *
 * WHY IT BROKE. LightningHandHost.reportSettledBoundary listed every horse
 * participant of a settled hand for a top-up intent, the horses a fast or
 * normal fold had already released too (#8045, 2026-10-25). Such a horse is
 * normally dealt into its next hand by then, so its intent pended behind
 * fn_lightning_player_live_hand, and fn_lightning_player_legality answered
 * TOP_UP_PENDING for it: when it folded that next hand it could not be matched
 * again until the hand it had left was over. Production NLH 1/2 Lightning
 * (563279fc), 2026-12-18 4:30-6:30 PM CST: 510 horse top-up intents, 239 of
 * them pending 5-90 s; idle_to_match p95 6.5-8.5 s at 16-18 players against
 * 4.8 s for PLO4 .25/.50, whose horses carry no 1/2 top-up habit.
 *
 * THE LAW. A horse is asked for a top-up only at a boundary that releases it
 * (it played the hand out, watched its fold out, or never folded): the same
 * rule auto-rebuy and every person's boundary already keep. One helper,
 * releasedAtThisBoundary, decides both lists, so they cannot drift apart.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access');
    }),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC');
    }),
  },
}));
import { LightningHandHost, releasedAtThisBoundary } from './LightningHandHost.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function hostWith(participants: Array<{ playerId: string; isHorse: boolean }>) {
  const host: any = Object.create(LightningHandHost.prototype);
  const report = vi.fn();
  host.deps = { onHandSettled: report };
  host.rules = { big_blind: 2, small_blind: 1 };
  host.participants = new Map(participants.map((p) => [p.playerId, p]));
  return { host, report };
}

describe('a Lightning horse tops up only at its own boundary', () => {
  it('lists only the horses this settlement releases', async () => {
    const { host, report } = hostWith([
      { playerId: 'fast-folder', isHorse: true },
      { playerId: 'normal-folder', isHorse: true },
      { playerId: 'watcher', isHorse: true },
      { playerId: 'showdown', isHorse: true },
      { playerId: 'person', isHorse: false },
    ]);
    await host.reportSettledBoundary([
      { playerId: 'fast-folder', foldType: 'fast', stackAfter: 198 },
      { playerId: 'normal-folder', foldType: 'normal', stackAfter: 199 },
      { playerId: 'watcher', foldType: 'watch', stackAfter: 196 },
      { playerId: 'showdown', foldType: 'none', stackAfter: 150 },
      { playerId: 'person', foldType: 'none', stackAfter: 250 },
    ]);
    const boundary = report.mock.calls[0][0];
    expect(boundary.horsePlayers).toEqual([{ playerId: 'watcher' }, { playerId: 'showdown' }]);
    expect(boundary.players.map((p: { playerId: string }) => p.playerId)).toEqual([
      'watcher',
      'showdown',
      'person',
    ]);
  });

  it('a hand every horse folded early asks no horse at all', async () => {
    const { host, report } = hostWith([
      { playerId: 'a', isHorse: true },
      { playerId: 'b', isHorse: true },
      { playerId: 'person', isHorse: false },
    ]);
    await host.reportSettledBoundary([
      { playerId: 'a', foldType: 'fast', stackAfter: 199 },
      { playerId: 'b', foldType: 'normal', stackAfter: 198 },
      { playerId: 'person', foldType: 'none', stackAfter: 203 },
    ]);
    expect(report.mock.calls[0][0].horsePlayers).toEqual([]);
  });

  it('one helper decides who a boundary releases', () => {
    expect(releasedAtThisBoundary('fast')).toBe(false);
    expect(releasedAtThisBoundary('normal')).toBe(false);
    expect(releasedAtThisBoundary('watch')).toBe(true);
    expect(releasedAtThisBoundary('none')).toBe(true);
    expect(releasedAtThisBoundary(undefined)).toBe(true);
    const src = readFileSync(
      fileURLToPath(new URL('./LightningHandHost.ts', import.meta.url)),
      'utf8'
    );
    const body = src.slice(
      src.indexOf('private async reportSettledBoundary('),
      src.indexOf('private jackpotHand(')
    );
    expect(body).toContain('releasedAtThisBoundary(');
    // The regression: horses read straight from the participants map.
    expect(body).not.toMatch(/horsePlayers\s*=\s*\[\.\.\.this\.participants\.values\(\)\]/);
  });
});
