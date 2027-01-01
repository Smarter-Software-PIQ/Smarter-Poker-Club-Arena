/**
 * "?register=1" opens the existing sign up card once and never when the
 * player is already registered (owner, 2026-12-31). The decision is
 * registerIntent.ts; the wiring is pinned from TournamentDetails' source.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  hasRegisterIntent,
  registerIntentStep,
  searchWithoutRegisterIntent,
} from '../../src/pages/tournament/registerIntent';

const open = {
  search: '?register=1',
  done: false,
  ready: true,
  registered: false,
  seatFirst: false,
  started: false,
  lateRegOpen: false,
  entryUnavailable: false,
};

describe('the register intent', () => {
  it('opens the sign up card for an unregistered player while registration is open', () => {
    expect(registerIntentStep(open)).toBe('open');
  });
  it('opens the late registration card once the event has started and late entry is open', () => {
    expect(registerIntentStep({ ...open, started: true, lateRegOpen: true })).toBe('open-late');
  });
  it('never opens for a registered player, but still clears the address', () => {
    expect(registerIntentStep({ ...open, registered: true })).toBe('consume');
    expect(
      registerIntentStep({ ...open, registered: true, started: true, lateRegOpen: true })
    ).toBe('consume');
  });
  it('opens nothing when entries are closed, full, or the game is seat-first', () => {
    expect(registerIntentStep({ ...open, entryUnavailable: true })).toBe('consume');
    expect(registerIntentStep({ ...open, started: true, lateRegOpen: false })).toBe('consume');
    expect(registerIntentStep({ ...open, seatFirst: true })).toBe('consume');
  });
  it('waits until the event and the player entry are read, so a registered player is never asked', () => {
    expect(registerIntentStep({ ...open, ready: false })).toBe('wait');
    expect(registerIntentStep({ ...open, ready: false, registered: true })).toBe('wait');
  });
  it('acts once: a mount that already acted ignores it', () => {
    expect(registerIntentStep({ ...open, done: true })).toBe('ignore');
  });
  it('ignores an address without the intent, or with another value', () => {
    for (const search of ['', '?register=0', '?register=true', '?watch=1', '?registered=1']) {
      expect(registerIntentStep({ ...open, search })).toBe('ignore');
      expect(hasRegisterIntent(search)).toBe(false);
    }
  });
  it('strips only its own parameter, so a refresh cannot reopen the card', () => {
    expect(searchWithoutRegisterIntent('?register=1')).toBe('');
    expect(searchWithoutRegisterIntent('?club=kings&register=1&tab=blinds')).toBe(
      '?club=kings&tab=blinds'
    );
    expect(hasRegisterIntent(searchWithoutRegisterIntent('?register=1&club=a'))).toBe(false);
  });
});

describe('the tournament page wiring', () => {
  const page = readFileSync('src/pages/tournament/TournamentDetails.tsx', 'utf8');
  const start = page.indexOf('const step = registerIntentStep({');
  const effect = page.slice(start, page.indexOf('}, [', start));

  it('opens only through the Register button handler, which shows the sign up card', () => {
    expect(start).toBeGreaterThan(0);
    expect(effect).toContain("if (step === 'open') handleRegisterRef.current(false);");
    expect(effect).toContain("else if (step === 'open-late') handleRegisterRef.current(true);");
    // Never a registration or a charge of its own.
    expect(effect).not.toMatch(/registerMtt|supabase|\.rpc\(|fn_register/);
  });
  it('marks the intent done and replaces the address before opening', () => {
    const done = effect.indexOf('registerIntentDoneRef.current = true;');
    const strip = effect.indexOf(
      'navigate({ search: searchWithoutRegisterIntent(search) }, { replace: true });'
    );
    const opened = effect.indexOf('handleRegisterRef.current(false)');
    expect(done).toBeGreaterThan(0);
    expect(strip).toBeGreaterThan(done);
    expect(opened).toBeGreaterThan(strip);
  });
  it('reads registration from the entries as well as the flag, and resets per tournament', () => {
    expect(effect).toContain(
      'isRegistered || (!!user && entries.some((e) => e.user_id === user.id))'
    );
    expect(page).toContain('registerIntentDoneRef.current = false;');
  });
});
