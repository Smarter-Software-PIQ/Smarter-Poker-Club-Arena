/**
 * Where a member is, as one value (2026-12-31): the rows of the one answer
 * become structured values, the label is the line the card already prints,
 * and anything that cannot be read is dropped.
 */
import { describe, expect, it } from 'vitest';
import {
  currentLocationLabel,
  parseMemberLocation,
  parseMemberLocations,
  sameMemberLocations,
} from '../../src/lib/memberLocation';

const row = {
  user_id: 'a',
  area: 'Club Arena',
  page: 'Watching A Table',
  detail: null,
  table_id: 't1',
  table_name: 'kings cash',
  table_stakes: '1/2',
  idle_seconds: 240.7,
  online: true,
  seen_at: '2026-12-31T12:00:00Z',
};

describe('parseMemberLocation', () => {
  it('reads every field, and names the table with its stakes', () => {
    expect(parseMemberLocation(row)).toEqual([
      'a',
      {
        label: 'Club Arena \u00b7 Watching A Table',
        area: 'Club Arena',
        page: 'Watching A Table',
        detail: null,
        tableId: 't1',
        tableName: 'Kings Cash \u00b7 1/2',
        idleSeconds: 240,
        online: true,
        seenAt: Date.parse('2026-12-31T12:00:00Z'),
      },
    ]);
  });

  it('never names a table the database did not name', () => {
    const [, value] = parseMemberLocation({ ...row, table_id: null })!;
    expect(value.tableId).toBeNull();
    expect(value.tableName).toBeNull();
  });

  it('an offline member is a last-seen value, and prints no current label', () => {
    const [, value] = parseMemberLocation({ ...row, online: false, idle_seconds: 0 })!;
    expect(value.online).toBe(false);
    expect(currentLocationLabel(value)).toBeUndefined();
    expect(currentLocationLabel(parseMemberLocation(row)![1])).toBe(
      'Club Arena \u00b7 Watching A Table'
    );
    expect(currentLocationLabel(undefined)).toBeUndefined();
  });

  it('a row of the older door (area and page only) is a current report', () => {
    const [, value] = parseMemberLocation({ user_id: 'b', area: 'World Hub', page: 'Trivia' })!;
    expect(value).toMatchObject({ label: 'World Hub \u00b7 Trivia', online: true, seenAt: null });
  });

  it('drops what it cannot read', () => {
    const answer = parseMemberLocations([
      row,
      { user_id: 'b', area: 'Club Arena', page: ' ' },
      { user_id: 7, area: 'Club Arena', page: 'Lobby' },
      null,
      'x',
    ]);
    expect([...answer.keys()]).toEqual(['a']);
    expect(parseMemberLocations({ not: 'rows' }).size).toBe(0);
  });
});

describe('sameMemberLocations', () => {
  it('is true only when every member says the same thing', () => {
    const one = parseMemberLocations([row]);
    expect(sameMemberLocations(one, parseMemberLocations([row]))).toBe(true);
    expect(sameMemberLocations(one, parseMemberLocations([{ ...row, page: 'Lobby' }]))).toBe(false);
    expect(sameMemberLocations(one, parseMemberLocations([]))).toBe(false);
  });
});
