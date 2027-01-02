import { describe, expect, it } from 'vitest';
import {
  ANN,
  BOB,
  CLUB,
  club,
  CO_OWNER,
  OTHER_CLUB,
  OWNER,
  STRANGER,
  TABLE,
  type Club,
} from '../helpers/clubHorsesDb';

/**
 * AN OWNER READS WHAT HIS BORROWED HORSES DID, AND IS TOLD ONCE WHEN THEY STOP (owner order, 2027-01-02), on real PostgreSQL
 * with production's own bodies for every chip that moves.
 */
/** A real owner: the certificate's own accounts are told nothing. */
const real = () => {
  const c = club();
  c.engine(`UPDATE smarter_private.club_horse_stage SET stage = 'every_club';
    UPDATE public.profiles SET email = 'owner@example.test' WHERE id = '${OWNER}';`);
  return c;
};
const fresh = (c: Club) => c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
const told = (c: Club) =>
  c
    .engine(
      `SELECT user_id || '|' || (data->>'why') || '|' || title || '|' || message FROM public.notifications WHERE data->>'kind' = 'club_horses_stopped' ORDER BY created_at;`
    )
    .split('\n')
    .filter(Boolean);
const record = (c: Club, who = OWNER, days: number | null = 56, where = CLUB) =>
  c.as(who, `public.fn_club_horse_record('${where}', ${days})`);

describe('the record', () => {
  it('adds up to the ledger to the chip, and to itself, over visits, a rebuy, a late credit and one still out', () => {
    const c = real();
    c.set(true, 3, 5000);
    c.set(true, 3, 5000, OWNER, OTHER_CLUB);
    c.sit(ANN, 1);
    c.sit(BOB, 1, '00000000-0000-4000-8000-000000000204');
    const visit = (won: number) => {
      fresh(c);
      const horse = c.arrive().seated.find((s: { club_id: string }) => s.club_id === CLUB).horse_id;
      if (won > 0) c.wins(horse, ANN, won);
      if (won < 0) c.wins(ANN, horse, -won);
      return horse as string;
    };
    c.leave(visit(35.25));
    const second = visit(-200);
    c.engine(
      `SELECT public.fn_horse_fund_from_treasury((SELECT table_id FROM public.table_seats WHERE user_id = '${second}' AND left_at IS NULL),'${second}',200,gen_random_uuid());`
    );
    c.leave(second);
    // A credit paid after it went home.
    c.arrive(`'{}'::uuid[]`);
    c.engine(`BEGIN; SELECT public.fn_ca_declare_ledger('refund','table_stack','${TABLE}');
      SELECT set_config('app.club_membership_lifecycle_write','depart',true);
      UPDATE public.club_members SET chip_balance = chip_balance + 1.5 WHERE user_id = '${second}' AND club_id = '${CLUB}'; COMMIT;`);
    visit(0); // and one is still playing
    const answer = record(c);
    expect(answer.totals).toMatchObject({
      visits: 2,
      lent: 600,
      returned: 436.75,
      result: -163.25,
    });
    expect(answer.still_out).toEqual({ visits: 1, lent: 200 });
    const [lent, home] = c
      .engine(
        `SELECT (SELECT sum(amount) FROM public.chip_ledger WHERE category = 'horse_funding' AND from_entity_id = '${CLUB}'),
                (SELECT sum(amount) FROM public.chip_ledger WHERE category = 'club_bank_claim' AND to_entity_id = '${CLUB}');`
      )
      .split('|')
      .map(Number);
    expect(answer.totals.lent + answer.still_out.lent).toBe(lent);
    expect(answer.totals.returned).toBe(home);
    for (const list of [answer.days, answer.weeks])
      for (const field of ['visits', 'lent', 'returned', 'result', 'rake'])
        expect(list.reduce((sum: number, row: Record<string, number>) => sum + row[field], 0)).toBe(
          answer.totals[field]
        );
    // The other club's Horses are its own.
    expect(record(c, OWNER, 56, OTHER_CLUB).totals.visits).toBe(0);
    expect(record(c, OWNER, 56, OTHER_CLUB).still_out.visits).toBeGreaterThan(0);
  });

  it('puts a visit on the day the Horse went home, in the accounting week, and shows eight weeks', () => {
    const c = real();
    c.set(true);
    c.engine(`INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, status, lent, returned, opened_at, closed_at)
      SELECT '${CLUB}', gen_random_uuid(), gen_random_uuid(), 'closed', 100, 100 + n, t - interval '1 hour', t FROM (
        -- Sunday 11:59 PM and Monday 12:00 AM, Pacific, are two days and two weeks; the last is nine weeks back.
        VALUES (1, (date_trunc('week', now() AT TIME ZONE 'America/Los_Angeles') - interval '1 minute') AT TIME ZONE 'America/Los_Angeles'),
               (2, date_trunc('week', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'),
               (4, (date_trunc('week', now() AT TIME ZONE 'America/Los_Angeles') - interval '56 days') AT TIME ZONE 'America/Los_Angeles')) x(n, t);`);
    const all = record(c);
    expect(all.weeks).toHaveLength(8);
    expect(all.weeks.slice(0, 3).map((w: { result: number }) => w.result)).toEqual([2, 1, 0]);
    expect(all.days.map((d: { result: number }) => d.result)).toEqual([2, 1]);
    expect(all.days[0].day).toBe(all.weeks[0].week_start);
    expect(all.days[1].day).toBe(all.weeks[1].week_end);
    expect(all.from).toBe(all.weeks[7].week_start);
    expect(record(c, OWNER, 7).weeks).toHaveLength(1);
    expect(record(c, OWNER, 8).weeks).toHaveLength(2);
    expect(record(c, OWNER, 9000).weeks).toHaveLength(8);
    expect(record(c, OWNER, null).weeks).toHaveLength(8);
  });

  it('counts the whole rake of each hand a borrowed Horse was in, once, and no other hand', () => {
    const c = real();
    c.set(true, 3, 5000);
    c.sit(ANN, 1);
    c.sit(BOB, 2);
    c.arrive();
    c.arrive();
    const [one, two] = c.seated();
    const hand = (n: number, at: string, ...players: [string, number][]) =>
      c.engine(
        players
          .map(
            ([
              who,
              rake,
            ]) => `INSERT INTO public.accounting_cash_rake_sources(rake_record_id, player_id, club_id, earned_at, rake_credit)
              VALUES ('00000000-0000-4000-8000-00000000090${n}','${who}','${CLUB}',${at},${rake});`
          )
          .join('\n')
      );
    hand(1, 'now()', [ANN, 0.4], [one, 0.3], [two, 0.3]); // two Horses in one hand: counted once
    hand(2, 'now()', [ANN, 0.5], [two, 0.25]);
    hand(3, 'now()', [ANN, 5], [BOB, 5]); // people only
    hand(4, `now() - interval '3 days'`, [ANN, 7], [one, 7]); // before it was borrowed
    expect(record(c).totals).toMatchObject({ visits: 0, rake: 1.75, result: 0 });
    expect(record(c).days).toHaveLength(1);
  });

  it('is for the owner and a co-owner alone', () => {
    const c = real();
    c.set(true);
    expect(record(c, CO_OWNER)).toMatchObject({ success: true });
    for (const who of [ANN, STRANGER])
      expect(record(c, who)).toEqual({
        success: false,
        error: 'Only The Owner Or A Co-Owner Can See This',
      });
    c.engine(`UPDATE public.club_members SET status = 'suspended' WHERE user_id = '${CO_OWNER}';`);
    expect(record(c, CO_OWNER)).toMatchObject({ success: false });
    expect(
      c.engine(
        `SELECT has_function_privilege('anon','public.fn_club_horse_record(uuid,integer)','EXECUTE');`
      )
    ).toBe('f');
  });
});

describe('one notice a spell', () => {
  it('the limit: nothing while Horses still play, one when the last has gone, and no more however long it lasts', () => {
    const c = real();
    c.set(true, 3, 250);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    c.sit(BOB, 6);
    c.arrive();
    expect(c.state()).toMatchObject({ waiting_for: 'limit', playing: 1 });
    expect(told(c)).toEqual([]); // the limit is only doing what he asked
    c.wins(ANN, horse, 200);
    c.leave(horse);
    fresh(c);
    for (let i = 0; i < 5; i++) c.arrive();
    expect(told(c)).toEqual([
      `${OWNER}|limit|Your Horses Reached Your Limit|River: No Horse Can Sit Down Now. Chips At Risk Are 200 Of Your 250. You Can Change The Limit In Club Settings.`,
    ]);
    c.engine(
      `UPDATE smarter_private.club_horse_settings SET told_at = told_at - interval '9 days';`
    );
    c.arrive();
    expect(told(c)).toHaveLength(1);
    expect(
      c.engine(
        `SELECT DISTINCT link || '|' || type FROM public.notifications WHERE data->>'kind' = 'club_horses_stopped';`
      )
    ).toBe(`/hub/club-arena/clubs/${CLUB}/settings|system`);
    // He raises it, a Horse comes and loses, and it is reached again: that is a new spell.
    c.set(true, 3, 450);
    const next = c.arrive().seated[0].horse_id;
    c.wins(ANN, next, 200);
    c.leave(next);
    fresh(c);
    c.arrive();
    c.arrive();
    expect(told(c)).toHaveLength(2);
  });

  it('the bank: one notice, and a bank that goes up and down all day brings no second one', () => {
    const c = real();
    c.set(true, 3, 5000);
    c.sit(ANN, 1);
    const bank = (chips: number) =>
      c.engine(`UPDATE public.clubs SET chip_treasury = ${chips} WHERE id = '${CLUB}';`);
    for (let i = 0; i < 3; i++) {
      bank(150.5);
      fresh(c);
      c.arrive();
      c.arrive();
      bank(9000);
      const came = c.arrive().seated;
      expect(came).toHaveLength(1);
      c.leave(came[0].horse_id);
    }
    expect(told(c)).toEqual([
      `${OWNER}|bank|The Club Bank Is Too Low For Horses|River: No Horse Can Sit Down Now. The Club Bank Has 150.50 Chips, Less Than The Next Horse Needs. Add Chips Or Open A Smaller Game.`,
    ]);
    // A day later it is news again.
    c.engine(
      `UPDATE smarter_private.club_horse_settings SET told_at = told_at - interval '25 hours';`
    );
    bank(150.5);
    fresh(c);
    c.arrive();
    expect(told(c)).toHaveLength(2);
  });

  it('stopped by somebody other than the people who run it: told once; by themselves: not told', () => {
    const c = real();
    const stop = (why: string) =>
      c.engine(`SELECT smarter_private.club_horses_stop('${CLUB}','${why}');
        SELECT smarter_private.club_horses_stop('${CLUB}','${why}');`);
    for (const why of ['owner', 'closing', 'union']) {
      c.set(true);
      stop(why);
    }
    expect(told(c)).toEqual([]);
    for (const why of ['platform', 'owner_changed', 'staff_changed']) {
      c.set(true);
      stop(why);
    }
    expect(told(c).map((line) => line.split('|')[1])).toEqual([
      'platform',
      'owner_changed',
      'staff_changed',
    ]);
  });

  it("the certificate's own accounts are never told, and a notice that cannot be written stops nothing", () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.engine(`UPDATE public.clubs SET chip_treasury = 10 WHERE id = '${CLUB}';`);
    c.arrive();
    expect(c.state()).toMatchObject({ waiting_for: 'bank' });
    expect(told(c)).toEqual([]);
    const r = real();
    r.set(true);
    r.sit(ANN, 1);
    r.engine(`ALTER TABLE public.notifications ADD CONSTRAINT broken CHECK (false) NOT VALID;
      UPDATE public.clubs SET chip_treasury = 10 WHERE id = '${CLUB}';`);
    r.arrive();
    expect(r.state()).toMatchObject({ waiting_for: 'bank', enabled: true });
  });

  it('every word a player reads starts with a capital, and no dash or dollar sign is in it', () => {
    const c = real();
    const body = c.engine(
      `SELECT prosrc FROM pg_proc WHERE proname = 'club_horse_setting_tells_owner';`
    );
    const words = [...body.matchAll(/'((?:[A-Z][^'\s]*)(?: [^']*)?)'/g)].map((m) => m[1]);
    expect(words.length).toBeGreaterThan(9);
    for (const line of words) expect(line).not.toMatch(/\s[a-z]|[\u2014$!]/);
  });
});
