import { describe, expect, it } from 'vitest';
import { flattenRepeats, groupRepeats } from '../../src/lib/notificationRepeats';
import {
  TURNED_OFF_EXCLUSION_OR,
  isNotificationTypeTurnedOff,
} from '../../src/lib/notificationTypeMute';

const row = (id: string, type: string, title: string, read = false) => ({ id, type, title, read });
const unread = (r: { read: boolean }) => !r.read;

describe('repeated notifications fold behind their newest row', () => {
  it('groups only back-to-back rows of the same type and title', () => {
    const rows = [
      row('a', 'daily_challenge', 'Daily Missions Are Live'),
      row('b', 'daily_challenge', 'Daily Missions Are Live'),
      row('c', 'bonus', 'Bonus'),
      row('d', 'daily_challenge', 'Daily Missions Are Live'),
    ];
    expect(groupRepeats(rows).map((g) => [g.head.id, g.rest.map((r) => r.id)])).toEqual([
      ['a', ['b']],
      ['c', []],
      ['d', []],
    ]);
  });

  it('shows a key with the folded count and unread count, and every row when expanded', () => {
    const rows = [
      row('a', 'daily_challenge', 'Daily Missions Are Live'),
      row('b', 'daily_challenge', 'Daily Missions Are Live'),
      row('c', 'daily_challenge', 'Daily Missions Are Live', true),
    ];
    expect(flattenRepeats(rows, new Set(), unread)).toEqual([
      { kind: 'row', row: rows[0] },
      { kind: 'more', headId: 'a', count: 2, unread: 1 },
    ]);
    expect(
      flattenRepeats(rows, new Set(['a']), unread).map((i) =>
        i.kind === 'row' ? i.row.id : 'more'
      )
    ).toEqual(['a', 'b', 'c']);
  });

  it('never folds rows with no type', () => {
    expect(groupRepeats([row('a', '', 'x'), row('b', '', 'x')])).toHaveLength(2);
  });
});

describe('a row the database stored as turned off is never shown', () => {
  it('hides by the marker even when no type is turned off now', () => {
    expect(
      isNotificationTypeTurnedOff(
        { type: 'daily_challenge', data: { turned_off: true } },
        new Set()
      )
    ).toBe(true);
    expect(
      isNotificationTypeTurnedOff({ type: 'daily_challenge', data: { source: 'x' } }, new Set())
    ).toBe(false);
    expect(isNotificationTypeTurnedOff({ type: 'daily_challenge', data: null }, new Set())).toBe(
      false
    );
  });

  it('the query filter keeps rows whose data has no marker', () => {
    // `not.eq` alone drops rows where the key is absent (NULL is not "not true").
    expect(TURNED_OFF_EXCLUSION_OR).toBe('data->>turned_off.is.null,data->>turned_off.neq.true');
  });
});
