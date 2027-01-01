import { beforeEach, describe, expect, it } from 'vitest';
import { rosterAnchorIndex } from '../../src/hooks/useRosterWindow';
import {
  defaultRosterWorkspace,
  rosterPositionKey,
  takeRosterReturnPosition,
  writeRosterReturnPosition,
  type RosterReturnPosition,
} from '../../src/lib/rosterWorkspace';

const list = (ids: string) => [...ids].map((user_id) => ({ user_id }));
const saved = (ids: string) => [...ids].map((user_id, i) => ({ user_id, offset: 40 - i * 152 }));

describe('the player a returning roster is held by', () => {
  it('is the top one, at any new row', () => {
    expect(rosterAnchorIndex(list('abcdefg'), saved('def'))).toEqual({ index: 3, saved: 0 });
    expect(rosterAnchorIndex(list('xxabcdefg'), saved('def'))).toEqual({ index: 5, saved: 0 });
  });
  it('is the next one when the top player alone moved or left', () => {
    expect(rosterAnchorIndex(list('dabcefg'), saved('def'))).toEqual({ index: 4, saved: 1 });
    expect(rosterAnchorIndex(list('abcefg'), saved('def'))).toEqual({ index: 3, saved: 1 });
  });
  it('is the first one present when no two are still neighbours, or nobody', () => {
    expect(rosterAnchorIndex(list('axdxexf'), saved('def'))).toEqual({ index: 2, saved: 0 });
    expect(rosterAnchorIndex(list('abc'), saved('def'))).toBeNull();
    expect(rosterAnchorIndex(list('abc'), [])).toBeNull();
  });
});

describe('the saved return position', () => {
  const position: RosterReturnPosition = {
    version: 1,
    entryKey: 'entry',
    workspace: defaultRosterWorkspace(),
    viewportTop: 5000,
    windowTop: 12,
  };
  const roundTrip = (extra: object) => {
    sessionStorage.setItem(rosterPositionKey('v', 'c'), JSON.stringify({ ...position, ...extra }));
    return takeRosterReturnPosition('v', 'c', 'entry');
  };
  beforeEach(() => sessionStorage.clear());

  it('carries the players on screen and their row', () => {
    const full = { ...position, players: saved('def'), row: 33 };
    writeRosterReturnPosition('v', 'c', full);
    expect(takeRosterReturnPosition('v', 'c', 'entry')).toEqual(full);
  });
  it('keeps its pixels when it has no players, or malformed ones', () => {
    for (const extra of [
      {},
      { players: [], row: 3 },
      { players: 'def' },
      { players: [null] },
      { players: [{ user_id: '', offset: 1 }] },
      { players: [{ user_id: 'd', offset: 'x' }] },
      { players: [{ user_id: 'd', offset: 1e9 }] },
    ])
      expect(roundTrip(extra)).toEqual(position);
  });
  it('drops a row that is not a row', () => {
    for (const row of [-1, 1.5, 1e9, 'x'])
      expect(roundTrip({ players: saved('d'), row })).toEqual({ ...position, players: saved('d') });
  });
});
