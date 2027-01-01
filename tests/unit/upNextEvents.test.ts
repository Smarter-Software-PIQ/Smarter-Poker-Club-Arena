import { describe, expect, it } from 'vitest';
import {
  pickUpNext,
  upNextPath,
  upNextTimeWords,
  UP_NEXT_HORIZON_MS,
  type UpNextRow,
} from '../../src/lib/upNextEvents';

const NOW = Date.parse('2026-12-31T23:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
let n = 0;
const event = (over: Partial<UpNextRow> & { format_contract?: unknown }): UpNextRow => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  name: 'Night Owl Turbo (NLH)',
  status: 'REGISTERING',
  start_time: at(30),
  buy_in_amount: 9,
  buy_in_fee: 1,
  current_players: 12,
  max_players: null,
  is_private: false,
  format_contract: 'mtt-v2',
  late_reg_levels: 11,
  late_reg_mins: 0,
  current_level: 0,
  prize_pool_finalized: false,
  ...over,
});
const pick = (rows: UpNextRow[], playedPrice: number | null = 10, exclude: string[] = []) =>
  pickUpNext({ rows, now: NOW, excludeIds: new Set(exclude), playedPrice });

describe('what a knocked-out player is offered next', () => {
  it('offers the soonest event, then the soonest one at or below what they just played', () => {
    const big = event({
      name: 'Nightly 35K',
      start_time: at(10),
      buy_in_amount: 31.5,
      buy_in_fee: 3.5,
    });
    const dear = event({
      name: '20 Chip Bounty',
      start_time: at(20),
      buy_in_amount: 18,
      buy_in_fee: 2,
    });
    const cheap = event({
      name: '3 Chip Turbo',
      start_time: at(40),
      buy_in_amount: 2.7,
      buy_in_fee: 0.3,
    });
    const later = event({ name: 'Free Buy', start_time: at(90), buy_in_amount: 0, buy_in_fee: 0 });
    expect(pick([later, cheap, dear, big]).map((o) => o.name)).toEqual([
      'Nightly 35K',
      '3 Chip Turbo',
    ]);
  });

  it('gives two affordable events when the soonest is itself affordable', () => {
    const a = event({ start_time: at(5), buy_in_amount: 4.5, buy_in_fee: 0.5 });
    const b = event({ start_time: at(15), buy_in_amount: 36, buy_in_fee: 4 });
    const c = event({ start_time: at(25), buy_in_amount: 9, buy_in_fee: 1 });
    expect(pick([a, b, c]).map((o) => o.id)).toEqual([a.id, c.id]);
  });

  it('an event priced exactly at what they played qualifies; one chip more does not', () => {
    const first = event({ start_time: at(5), buy_in_amount: 45, buy_in_fee: 5 });
    const equal = event({ start_time: at(15), buy_in_amount: 9, buy_in_fee: 1 });
    const over = event({ start_time: at(10), buy_in_amount: 10, buy_in_fee: 1 });
    expect(pick([first, over, equal], 10).map((o) => o.id)).toEqual([first.id, equal.id]);
    expect(pick([first, over], 10).map((o) => o.id)).toEqual([first.id]);
  });

  it('after a free event, or with the price unknown, only a free event is the second line', () => {
    const first = event({ start_time: at(5) });
    const paid = event({ start_time: at(10), buy_in_amount: 2.7, buy_in_fee: 0.3 });
    const free = event({ start_time: at(50), buy_in_amount: 0, buy_in_fee: 0 });
    expect(pick([first, paid, free], 0).map((o) => o.id)).toEqual([first.id, free.id]);
    expect(pick([first, paid, free], null).map((o) => o.id)).toEqual([first.id, free.id]);
  });

  it('a running event with late registration open counts, and comes first', () => {
    const running = event({
      status: 'RUNNING',
      start_time: at(-20),
      started_at: at(-20),
      current_level: 2,
    });
    const soon = event({ start_time: at(3) });
    const offers = pick([soon, running]);
    expect(offers.map((o) => o.id)).toEqual([running.id, soon.id]);
    expect(offers[0].lateRegistration).toBe(true);
    expect(upNextTimeWords(offers[0], NOW)).toBe('Late Registration Open');
  });

  it('never offers a running event whose entry has closed', () => {
    const closedByLevel = event({ status: 'RUNNING', started_at: at(-90), current_level: 11 });
    const finalized = event({ status: 'RUNNING', started_at: at(-90), prize_pool_finalized: true });
    const noLateReg = event({ status: 'RUNNING', started_at: at(-5), late_reg_levels: 0 });
    expect(pick([closedByLevel, finalized, noLateReg])).toEqual([]);
  });

  it('leaves out the event just played, events already entered, private, full and unreadable ones', () => {
    const played = event({ start_time: at(5) });
    const entered = event({ start_time: at(6) });
    const priv = event({ start_time: at(7), is_private: true });
    const full = event({
      start_time: at(8),
      max_players: 9,
      current_players: 9,
      format_contract: 'sng-v1',
    });
    const unknown = event({ start_time: at(9), format_contract: null });
    const cancelled = event({ start_time: at(9), status: 'CANCELLED' });
    const announced = event({ start_time: at(9), status: 'ANNOUNCED' });
    const nameless = event({ start_time: at(9), name: '  ' });
    expect(
      pick([played, entered, priv, full, unknown, cancelled, announced, nameless], 10, [
        played.id,
        entered.id,
      ])
    ).toEqual([]);
  });

  it('leaves out a start that has passed, and one beyond the horizon', () => {
    const passed = event({ start_time: at(-1) });
    const far = event({ start_time: new Date(NOW + UP_NEXT_HORIZON_MS + 60_000).toISOString() });
    const edge = event({ start_time: new Date(NOW + UP_NEXT_HORIZON_MS).toISOString() });
    expect(pick([passed, far, edge]).map((o) => o.id)).toEqual([edge.id]);
  });

  it('says nothing when nothing is available, and never repeats one event', () => {
    expect(pick([])).toEqual([]);
    const only = event({ start_time: at(5), buy_in_amount: 0, buy_in_fee: 0 });
    expect(pick([only, { ...only }])).toHaveLength(1);
    expect(pickUpNext({ rows: [only], now: NaN, excludeIds: new Set(), playedPrice: 1 })).toEqual(
      []
    );
  });

  it('words the start and leads to the details page only', () => {
    const o = (minutes: number) => ({
      id: 'x',
      name: 'n',
      price: 0,
      startsAtMs: NOW + minutes * 60_000,
      lateRegistration: false,
    });
    expect(upNextTimeWords(o(12), NOW)).toBe('Starts In 12 Min');
    expect(upNextTimeWords(o(0.2), NOW)).toBe('Starts In 1 Min');
    expect(upNextTimeWords(o(60), NOW)).toBe('Starts In 1 Hr');
    expect(upNextTimeWords(o(125), NOW)).toBe('Starts In 2 Hr 5 Min');
    expect(upNextPath({ id: 'abc' })).toBe('/tournaments/abc');
  });
});
