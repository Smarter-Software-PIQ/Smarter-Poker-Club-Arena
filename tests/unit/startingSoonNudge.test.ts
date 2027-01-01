import { describe, expect, it } from 'vitest';
import {
  emptyNudgeLedger,
  isFacingAction,
  nudgeMessage,
  pickStartingSoonNudge,
  readNudgeLedger,
  recordNudge,
  writeNudgeLedger,
  STARTING_SOON_NUDGE_GAP_MS,
  type NudgeCandidate,
  type NudgeGate,
} from '../../src/lib/startingSoonNudge';

const NOW = Date.parse('2026-12-31T23:00:00Z');
const c = (over: Partial<NudgeCandidate> = {}): NudgeCandidate => ({
  tournamentId: 't1',
  name: '3 Chip Turbo',
  price: 3,
  startsAtMs: NOW + 5 * 60_000,
  registeredByViewer: false,
  ...over,
});
const gate = (over: Partial<NudgeGate> = {}): NudgeGate => ({
  now: NOW,
  ledger: emptyNudgeLedger(),
  facingAction: false,
  muted: false,
  ...over,
});

describe('the starting-soon nudge', () => {
  it('speaks for a free or small event to a player who is not registered', () => {
    expect(pickStartingSoonNudge([c()], gate())?.tournamentId).toBe('t1');
    expect(pickStartingSoonNudge([c({ price: 0 })], gate())).not.toBeNull();
    expect(pickStartingSoonNudge([c({ price: 5 })], gate())).not.toBeNull();
  });

  it('is silent above five chips, for a registered player, and outside the window', () => {
    expect(pickStartingSoonNudge([c({ price: 5.5 })], gate())).toBeNull();
    expect(pickStartingSoonNudge([c({ price: Number.NaN })], gate())).toBeNull();
    expect(pickStartingSoonNudge([c({ registeredByViewer: true })], gate())).toBeNull();
    expect(pickStartingSoonNudge([c({ startsAtMs: NOW + 5 * 60_000 + 1 })], gate())).toBeNull();
    expect(pickStartingSoonNudge([c({ startsAtMs: NOW + 59_000 })], gate())).toBeNull();
    expect(pickStartingSoonNudge([c({ startsAtMs: NOW - 1 })], gate())).toBeNull();
  });

  it('is told once per event', () => {
    const ledger = recordNudge(emptyNudgeLedger(), 't1', NOW - STARTING_SOON_NUDGE_GAP_MS);
    expect(pickStartingSoonNudge([c()], gate({ ledger }))).toBeNull();
    expect(pickStartingSoonNudge([c({ tournamentId: 't2' })], gate({ ledger }))?.tournamentId).toBe(
      't2'
    );
  });

  it('never speaks twice inside twenty minutes, whatever the event', () => {
    const ledger = recordNudge(emptyNudgeLedger(), 't1', NOW - STARTING_SOON_NUDGE_GAP_MS + 1);
    expect(pickStartingSoonNudge([c({ tournamentId: 't2' })], gate({ ledger }))).toBeNull();
  });

  it('never speaks to a player facing action, and offers the same event once they are not', () => {
    expect(pickStartingSoonNudge([c()], gate({ facingAction: true }))).toBeNull();
    expect(pickStartingSoonNudge([c()], gate({ now: NOW + 30_000 }))?.tournamentId).toBe('t1');
  });

  it('a muted type stays muted, and an unreadable switch is silence', () => {
    expect(pickStartingSoonNudge([c()], gate({ muted: true }))).toBeNull();
    expect(pickStartingSoonNudge([c()], gate({ muted: null }))).toBeNull();
  });

  it('picks one: the soonest, then the cheapest', () => {
    const picked = pickStartingSoonNudge(
      [
        c({ tournamentId: 'late', startsAtMs: NOW + 4 * 60_000 }),
        c({ tournamentId: 'dear', startsAtMs: NOW + 2 * 60_000, price: 5 }),
        c({ tournamentId: 'free', startsAtMs: NOW + 2 * 60_000, price: 0 }),
      ],
      gate()
    );
    expect(picked?.tournamentId).toBe('free');
  });

  it('remembers on the device per player and forgets after a day', () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    writeNudgeLedger('u1', recordNudge(emptyNudgeLedger(), 't1', NOW), store);
    expect(readNudgeLedger('u1', store)).toEqual({ lastAt: NOW, seen: { t1: NOW } });
    expect(readNudgeLedger('u2', store)).toEqual(emptyNudgeLedger());
    const next = recordNudge(readNudgeLedger('u1', store), 't2', NOW + 25 * 60 * 60_000);
    expect(Object.keys(next.seen)).toEqual(['t2']);
    data.set('ca-starting-soon-nudge-v1:u3', '{not json');
    expect(readNudgeLedger('u3', store)).toEqual(emptyNudgeLedger());
    expect(readNudgeLedger('u1', null)).toEqual(emptyNudgeLedger());
  });

  it('words the toast without a dash and reads facing action from the table itself', () => {
    expect(nudgeMessage(c({ price: 0 }), NOW)).toBe('3 Chip Turbo Starts In 5 Min, Free To Enter');
    expect(nudgeMessage(c(), NOW)).toBe('3 Chip Turbo Starts In 5 Min, 3 To Enter');
    expect(nudgeMessage(c(), NOW)).not.toMatch(/[\u2013\u2014]/);
    const asked: string[] = [];
    const root = (found: boolean) => ({
      querySelector: (sel: string) => (asked.push(sel), found ? ({} as Element) : null),
    });
    expect(isFacingAction(root(true))).toBe(true);
    expect(isFacingAction(root(false))).toBe(false);
    expect(isFacingAction(null)).toBe(false);
    expect(asked[0]).toContain('.action-panel--active');
    expect(asked[0]).toContain('.table-tab-bar__tab--turn');
  });
});
