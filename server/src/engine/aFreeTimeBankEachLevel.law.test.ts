/**
 * ONE FREE TIME BANK PER TOURNAMENT LEVEL (Dan 2026-12-06, binding):
 *   "SURE GIVE EACH PLAYER ONE TIME BANK PER LEVEL, (THEY DO NOT CARRY OVER)"
 *
 * Pinned here:
 *  - every player at a tournament table gets one whole 20s bank per level;
 *  - it is spent before the player's own banks and costs them nothing;
 *  - it works for a player whose own pool is empty;
 *  - an unused one is REPLACED at the next level, never added to;
 *  - a player moved to another table of the same tournament does not collect
 *    a second one on the same level;
 *  - what is saved (paid uses) never includes it;
 *  - the per-street cap of 2 still holds.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TimeBankEngine,
  forgetTournamentSpentLevelBanks,
  type TimeBankEvent,
} from './TimeBankEngine.js';
import { PreciseActionTimer } from './PreciseActionTimer.js';
import {
  forgetTournamentLevel,
  publishTournamentLevel,
  tournamentLevelFor,
} from '../tournament/tournamentLevelRegistry.js';

const T1 = 't1';
const T2 = 't2';
const EVENT = 'tournament-1';
const noop = () => {};

function engine(events: TimeBankEvent[] = []) {
  return new TimeBankEngine(new PreciseActionTimer(), (e) => events.push(e));
}

afterEach(() => TimeBankEngine.resetLevelBankLedgerForTests());

describe('one free time bank per tournament level', () => {
  it('gives a player with no banks of their own one whole bank, free', () => {
    const events: TimeBankEvent[] = [];
    const tbe = engine(events);
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);

    tbe.applyLevelBank(T1, EVENT, 3, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(true);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(1);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(0);

    expect(tbe.tryActivate(T1, 'u', noop)).toBe('activated');
    expect(tbe.getPlayerBank(T1, 'u')!.currentUseSeconds).toBe(20);
    tbe.playerActed(T1, 'u');

    const stopped = events.find((e) => e.type === 'TIME_BANK_STOPPED')!;
    expect(stopped.fromLevelBank).toBe(true);
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(0);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(0);
    expect(tbe.tryActivate(T1, 'u', noop)).toBe('depleted');
  });

  it("is spent before the player's own banks and leaves them untouched", () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(3);

    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(40);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(2);

    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(20);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(1);
  });

  it("an expiring free bank does not drain the player's own pool either", () => {
    const events: TimeBankEvent[] = [];
    const timer = new PreciseActionTimer();
    const tbe = new TimeBankEngine(timer, (e) => events.push(e));
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.activate(T1, 'u', noop);
    // Fire the countdown's expiry directly.
    (tbe as unknown as { onTimeBankExpired: (t: string, p: string) => void }).onTimeBankExpired(
      T1,
      'u'
    );
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(40);
    expect(events.find((e) => e.type === 'TIME_BANK_EXPIRED')?.fromLevelBank).toBe(true);
    timer.cancelTimer(T1, 'timebank:u');
  });

  it('does not carry over: an unused bank is replaced at the next level, not added to', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.applyLevelBank(T1, EVENT, 2, ['u']);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(1);
  });

  it('a spent bank comes back at the next level, and not before', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);
    tbe.applyLevelBank(T1, EVENT, 2, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(true);
  });

  it('a player moved to another table does not collect a second one on the same level', () => {
    const tbe1 = engine();
    const tbe2 = engine();
    tbe1.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe1.applyLevelBank(T1, EVENT, 4, ['u']);
    tbe1.activate(T1, 'u', noop);
    tbe1.playerActed(T1, 'u');

    tbe2.initializePlayer(T2, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe2.applyLevelBank(T2, EVENT, 4, ['u']);
    expect(tbe2.hasTimeBank(T2, 'u')).toBe(false);
    tbe2.applyLevelBank(T2, EVENT, 5, ['u']);
    expect(tbe2.hasTimeBank(T2, 'u')).toBe(true);
  });

  it('can be armed early like any bank, and still respects two per street', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.arm(T1, 'u')).toBe(true);
    tbe.disarm(T1, 'u');
    for (let i = 0; i < 2; i++) {
      expect(tbe.activate(T1, 'u', noop)).toBe(true);
      tbe.playerActed(T1, 'u');
    }
    expect(tbe.tryActivate(T1, 'u', noop)).toBe('street_limit');
  });

  it('a cash table never gets one', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, '', 1, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);
  });

  it('forgets spent level-bank ledger entries for only the specified terminal tournament', () => {
    const tbe = engine();
    const otherEvent = `${EVENT}0`;
    tbe.initializePlayer(T1, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T1, 'u2', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T2, 'u1', { remainingSeconds: 0, usesRemaining: 0 });

    tbe.applyLevelBank(T1, EVENT, 0, ['u1', 'u2']);
    tbe.activate(T1, 'u1', noop);
    tbe.playerActed(T1, 'u1');
    tbe.activate(T1, 'u2', noop);
    tbe.playerActed(T1, 'u2');

    tbe.applyLevelBank(T2, otherEvent, 0, ['u1']);
    tbe.activate(T2, 'u1', noop);
    tbe.playerActed(T2, 'u1');

    expect(forgetTournamentSpentLevelBanks('')).toBe(0);
    expect(forgetTournamentSpentLevelBanks(EVENT)).toBe(2);
    // Prefix-similar tournament id is untouched.
    expect(forgetTournamentSpentLevelBanks(EVENT)).toBe(0);

    const fresh1 = engine();
    fresh1.initializePlayer(T1, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    fresh1.applyLevelBank(T1, EVENT, 0, ['u1']);
    expect(fresh1.hasTimeBank(T1, 'u1')).toBe(true);

    const fresh2 = engine();
    fresh2.initializePlayer(T2, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    fresh2.applyLevelBank(T2, otherEvent, 0, ['u1']);
    expect(fresh2.hasTimeBank(T2, 'u1')).toBe(false);
    expect(forgetTournamentSpentLevelBanks(otherEvent)).toBe(1);
  });

  it('publishes Level 0 before launching tables and cleans registry & spent ledger on stop/terminal', () => {
    publishTournamentLevel(EVENT, 0);
    expect(tournamentLevelFor(EVENT)).toBe(0);
    forgetTournamentLevel(EVENT);
    expect(tournamentLevelFor(EVENT)).toBeNull();

    const baseSrc = readFileSync(
      resolve(__dirname, '../tournament/TournamentManagerBase.ts'),
      'utf8'
    );
    const startAt = baseSrc.indexOf('private async startLifecycle(');
    const startTablesAt = baseSrc.indexOf('// Start table engines', startAt);
    expect(startAt).toBeGreaterThan(0);
    expect(startTablesAt).toBeGreaterThan(startAt);
    const beforeStartTables = baseSrc.slice(startAt, startTablesAt);
    expect(beforeStartTables).toContain(
      'publishTournamentLevel(this.tournamentId, this.currentLevel)'
    );

    const stageResumeAt = baseSrc.indexOf('private async driveStageResume(');
    const stageResumeEnd = baseSrc.indexOf('DAY ${target.stageNo} RESUMED', stageResumeAt);
    expect(stageResumeEnd).toBeGreaterThan(stageResumeAt);
    expect(baseSrc.slice(stageResumeAt, stageResumeEnd)).toContain(
      'publishTournamentLevel(this.tournamentId, this.currentLevel)'
    );

    const stopAt = baseSrc.indexOf('  stop(): Promise<void> {');
    const stopEnd = baseSrc.indexOf('  protected async stopAndWait()', stopAt);
    expect(stopEnd).toBeGreaterThan(stopAt);
    expect(baseSrc.slice(stopAt, stopEnd)).toContain('forgetTournamentLevel(this.tournamentId)');

    const terminalAt = baseSrc.indexOf('protected retireBlindClockAfterCommittedTerminal()');
    const terminalBody = baseSrc.slice(terminalAt, baseSrc.indexOf('\n  }\n', terminalAt));
    expect(terminalBody).toContain('forgetTournamentLevel(this.tournamentId)');
    expect(terminalBody).toContain('forgetTournamentSpentLevelBanks(this.tournamentId)');
  });
});
