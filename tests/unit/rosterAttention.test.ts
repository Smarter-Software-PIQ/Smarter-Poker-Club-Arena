/**
 * Who on the roster needs a look (2026-12-31): the three on-page tags and
 * their thresholds, all in src/lib/rosterAttention.ts. Nothing is sent.
 */
import { describe, expect, it } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';
import {
  ATTENTION_LABEL,
  ATTENTION_TONE,
  JUST_SAT_MS,
  STUCK_BIG_BLINDS,
  atCashierWithEmptyWallet,
  attentionFlags,
  attentionFromKey,
  attentionKey,
  needsAttention,
  seatIsStuck,
  seatJustSat,
} from '../../src/lib/rosterAttention';

const NOW = Date.parse('2026-12-31T20:00:00Z');
const seat = (extra: Partial<LiveSeat> = {}): LiveSeat => ({
  user_id: 'u',
  table_id: 't',
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: 'U',
  username: 'u',
  avatar_url: null,
  ...extra,
});
const at = (page: string, extra: Partial<MemberLocation> = {}): MemberLocation => ({
  label: `Club Arena \u00b7 ${page}`,
  area: 'Club Arena',
  page,
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online: true,
  seenAt: NOW,
  ...extra,
});

describe('Stuck', () => {
  it('is a cash session at or below minus one hundred big blinds', () => {
    expect(STUCK_BIG_BLINDS).toBe(100);
    expect(seatIsStuck(seat({ stack: 300, buyIn: 400, bigBlind: 1 }))).toBe(true);
    expect(seatIsStuck(seat({ stack: 300.01, buyIn: 400, bigBlind: 1 }))).toBe(false);
    expect(seatIsStuck(seat({ stack: 126.4, buyIn: 400, bigBlind: 2 }))).toBe(true);
    expect(seatIsStuck(seat({ stack: 500, buyIn: 400, bigBlind: 1 }))).toBe(false);
  });
  it('is never raised from a figure that is not known', () => {
    expect(seatIsStuck(seat({ stack: 0, buyIn: 400 }))).toBe(false);
    expect(seatIsStuck(seat({ stack: 0, bigBlind: 1 }))).toBe(false);
    expect(seatIsStuck(seat({ buyIn: 400, bigBlind: 1 }))).toBe(false);
    expect(seatIsStuck(seat({ stack: 0, buyIn: 400, bigBlind: 0 }))).toBe(false);
  });
  it('is a cash reading only', () => {
    expect(
      seatIsStuck(
        seat({ tournament_id: 'ev', is_tournament: true, stack: 0, buyIn: 400, bigBlind: 1 })
      )
    ).toBe(false);
  });
});

describe('Just Sat', () => {
  it('lasts two minutes from the start of the session', () => {
    expect(JUST_SAT_MS).toBe(120_000);
    expect(seatJustSat(seat({ seatedAt: NOW - 1_000 }), NOW)).toBe(true);
    expect(seatJustSat(seat({ seatedAt: NOW - 119_999 }), NOW)).toBe(true);
    expect(seatJustSat(seat({ seatedAt: NOW - 120_000 }), NOW)).toBe(false);
    expect(seatJustSat(seat(), NOW)).toBe(false);
  });
  it('holds for a seat the database stamped a little ahead of this device', () => {
    expect(seatJustSat(seat({ seatedAt: NOW + 20_000 }), NOW)).toBe(true);
  });
});

describe('At Cashier, Empty Wallet', () => {
  it('needs the Cashier or Wallet page, a current report and a 0.00 wallet', () => {
    expect(atCashierWithEmptyWallet(at('Cashier'), 0, true)).toBe(true);
    expect(atCashierWithEmptyWallet(at('Wallet'), 0.004, true)).toBe(true);
    expect(atCashierWithEmptyWallet(at('Cashier'), 0.01, true)).toBe(false);
    expect(atCashierWithEmptyWallet(at('Tournament Lobby'), 0, true)).toBe(false);
    expect(atCashierWithEmptyWallet(at('Cashier', { online: false }), 0, true)).toBe(false);
    expect(atCashierWithEmptyWallet(undefined, 0, true)).toBe(false);
  });
  it('is never said of a wallet the viewer cannot read', () => {
    expect(atCashierWithEmptyWallet(at('Cashier'), 0, false)).toBe(false);
    expect(atCashierWithEmptyWallet(at('Cashier'), null, true)).toBe(false);
    expect(atCashierWithEmptyWallet(at('Cashier'), undefined, true)).toBe(false);
  });
});

describe('the tags one card carries', () => {
  it('lists them in print order and round-trips through one key', () => {
    const flags = attentionFlags({
      tables: [
        seat({ stack: 10, buyIn: 400, bigBlind: 1 }),
        seat({ table_id: 't2', seatedAt: NOW - 5_000 }),
      ],
      canViewFinancials: true,
      now: NOW,
    });
    expect(flags).toEqual(['stuck', 'just_sat']);
    expect(attentionFromKey(attentionKey(flags))).toEqual(flags);
    expect(attentionFromKey(undefined)).toEqual([]);
    expect(attentionFromKey('stuck,nonsense')).toEqual(['stuck']);
  });
  it('puts Stuck and an empty wallet under Needs Attention, never Just Sat alone', () => {
    expect(needsAttention('stuck')).toBe(true);
    expect(needsAttention('cashier_empty')).toBe(true);
    expect(needsAttention('just_sat')).toBe(false);
    expect(needsAttention('stuck,just_sat')).toBe(true);
    expect(needsAttention(undefined)).toBe(false);
  });
  it('raises the cashier tag only off a table', () => {
    const base = { location: at('Cashier'), wallet: 0, canViewFinancials: true, now: NOW };
    expect(attentionFlags({ ...base, tables: [] })).toEqual(['cashier_empty']);
    expect(
      attentionFlags({ ...base, tables: [seat({ stack: 5, buyIn: 5, bigBlind: 1 })] })
    ).toEqual([]);
  });
  it('wears Title Case labels, the error ink for Stuck only, and no yellow', () => {
    expect(ATTENTION_LABEL).toEqual({
      stuck: 'Stuck',
      just_sat: 'Just Sat',
      cashier_empty: 'At Cashier, Empty Wallet',
    });
    expect(ATTENTION_TONE).toEqual({ stuck: 'danger', just_sat: 'live', cashier_empty: 'steel' });
  });
});
