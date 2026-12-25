import { expect, it } from 'vitest';
import {
  extractFlightLabel,
  groupMultiFlightSeries,
  flightGroupLabel,
} from '../../src/utils/tournamentLobbyFilters';

const a = {
  id: 'one',
  clubId: 'host',
  unionId: 'union',
  is_private: false,
  name: 'Winter Classic Day 1A',
};
const b = { ...a, id: 'two', name: 'Winter Classic Day 1B' };

it('keeps similarly named flights in different scopes separate even if a parent key was reused', () => {
  for (const parent of [null, 'series']) {
    for (const change of [
      { clubId: 'other' },
      { unionId: null },
      { is_private: true },
      { is_private: null },
    ]) {
      const rows = groupMultiFlightSeries([
        { ...a, parent_tournament_id: parent },
        { ...b, ...change, parent_tournament_id: parent },
      ]);
      expect(rows.map((item) => item.kind)).toEqual(['standalone', 'standalone']);
    }
  }
});
it('does not imply a shared series from two independent single-flight stage plans', () => {
  const day = {
    ...a,
    name: 'Winter Classic',
    is_multi_day: true,
    day_number: 1,
    total_days: 2,
    flight_number: 1,
  };
  expect(extractFlightLabel(day)).toBe('Day 1');
  expect(groupMultiFlightSeries([day, { ...day, id: b.id }])).toHaveLength(2);
});
it('uses recorded numbers before stale title text for linked opening flights', () => {
  expect(
    extractFlightLabel({ ...a, parent_tournament_id: 'parent', day_number: 1, flight_number: 3 })
  ).toBe('Day 1C');
});

it('does not count a parent or similarly named events as entry flights', () => {
  const parent = { ...a, id: 'final', day_number: 2 };
  const siblingRows = [a, b].map((row) => ({ ...row, parent_tournament_id: parent.id }));
  expect(flightGroupLabel([...siblingRows, parent])).toBe('2 Flights + Parent');
  expect(flightGroupLabel([...siblingRows])).toBe('2 Flights');
  expect(flightGroupLabel([a, b])).toBe('2 Events');
});
