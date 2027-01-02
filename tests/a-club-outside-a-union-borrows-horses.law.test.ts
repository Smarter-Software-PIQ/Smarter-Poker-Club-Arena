import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestMigrationMatching } from './helpers/latestMigration';

/**
 * LAW - A CLUB OUTSIDE A UNION BORROWS ITS HORSES (owner order, 2027-01-01).
 *
 * "An owner of a club outside every union can turn on Horses": paid by that club's own bank, never past the owner's
 * limit, only where a person is, and every chip home when it is turned off. The behaviour runs on PostgreSQL in
 * tests/unit/anOwnerBorrowsHorses.pg.test.ts. Most of the promises sit inside shared bodies that other work rewrites, so
 * this reads the NEWEST body of each one: a rewrite that loses its part fails here, whatever number it carries.
 */
const newest = (fn: string) => {
  const head = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION ${fn.replace('.', '\\.')}\\(`);
  const { sql } = latestMigrationMatching(head);
  const from = sql.slice(sql.search(head));
  const quote = from.match(/AS\s+(\$\w*\$)/)![1];
  const start = from.indexOf(quote) + quote.length;
  return from.slice(start, from.indexOf(quote, start)).replace(/--[^\n]*/g, '');
};

describe('the bank pays a Horse two ways, and both ask the one limit', () => {
  it('the limit is read under the lock of the club setting row, with losses in it and winnings out of it', () => {
    const may = newest('smarter_private.club_horse_may_borrow');
    expect(may).toMatch(
      /FROM smarter_private\.club_horse_settings WHERE club_id = p_club FOR UPDATE/
    );
    expect(may.indexOf('FOR UPDATE')).toBeLessThan(may.indexOf('club_horse_figures'));
    // Seven days, whatever is switched: an off and an on never start it again (2027-01-02).
    const figures = newest('smarter_private.club_horse_figures');
    expect(figures).toContain('f.chips_out + greatest(0, -f.seven_days)');
    expect(figures).toMatch(/closed_at > now\(\) - interval '7 days'\), 0\) AS seven_days/);
  });

  it('only the owner raises it past what the owner allowed', () => {
    expect(newest('public.fn_club_horses_set')).toContain(
      "IF v_role <> 'owner' AND p_max_chips > o.owner_max_chips THEN"
    );
  });

  it('a visit and a rebuy ask it before a chip leaves the bank', () => {
    const lend = newest('smarter_private.club_horse_lend');
    expect(lend.indexOf('club_horse_may_borrow')).toBeGreaterThan(-1);
    expect(lend.indexOf('club_horse_may_borrow')).toBeLessThan(lend.indexOf('chip_treasury'));
    const rebuy = newest('public.fn_horse_fund_from_treasury_before_maintenance_gate');
    expect(rebuy.indexOf('club_horse_may_borrow')).toBeGreaterThan(-1);
    expect(rebuy.indexOf('club_horse_may_borrow')).toBeLessThan(
      rebuy.indexOf('SELECT COALESCE(chip_treasury, 0)')
    );
    expect(rebuy).toContain('club_horse_borrowed(v_fund_club, p_user_id, v_from_treasury)');
  });

  it('no other door pays one', () => {
    expect(newest('public.fn_seed_horses_to_floor')).toContain('club_horse_settings');
    expect(newest('public.fn_ca_refuse_restricted_transfer')).toContain('club_horse_visits');
    expect(newest('smarter_private.club_horse_seat_check')).toContain(
      'fn_horse_seat_from_treasury'
    );
  });
});

describe('a chair, a person, and the way home', () => {
  it('every chair a Horse takes is checked, and needs a loan, the setting and a person', () => {
    expect(newest('public.fn_ca_horse_roster_seat_guard')).toContain(
      'PERFORM smarter_private.club_horse_seat_check(NEW.table_id, NEW.user_id'
    );
    const check = newest('smarter_private.club_horse_seat_check');
    for (const part of ['CLUB_HORSE_NOT_LENT', 'CLUB_HORSES_OFF', 'CLUB_HORSE_NEEDS_A_PERSON'])
      expect(check).toContain(part);
  });

  it('a person leaving is read for the Horses still there, and a Horse leaving takes its chips home', () => {
    expect(newest('public.fn_note_human_seat_seen')).toContain('club_horses_follow_people(tid)');
    const vacated = newest('public.trg_fn_close_session_when_seat_vacated');
    expect(vacated).toContain('club_horse_goes_home(v_club, NEW.user_id, NULL)');
    expect(vacated).toContain('club_horses_follow_people(NEW.table_id)');
    expect(newest('smarter_private.club_horses_send_home')).toContain("'forced'");
  });

  it('a return that met a busy bank, and a credit that comes late, still reach it', () => {
    expect(newest('public.fn_ca_horse_split_return_now')).toContain(
      'smarter_private.club_horse_bank(p_club, p_user)'
    );
    expect(newest('public.fn_ca_horse_split_return_late_credit')).toContain(
      "smarter_private.club_horse_goes_home(NEW.club_id, NEW.user_id, interval '5 seconds')"
    );
    expect(newest('smarter_private.club_horse_goes_home')).toMatch(/v_deadline THEN RAISE/);
    // A hand can reach it, so it never waits on a row the whole club shares.
    const bank = newest('smarter_private.club_horse_bank');
    expect(bank.match(/FOR (?:NO KEY )?UPDATE/g)).toHaveLength(2);
    expect(bank.match(/FOR NO KEY UPDATE NOWAIT/g)).toHaveLength(2);
  });

  it('a union table, the Diamond Arena and a tournament are answered before any of it is called', () => {
    const before = (fn: string, call: string, ...checks: string[]) => {
      const body = newest(fn);
      const head = body.slice(0, body.indexOf(call));
      expect(body).toContain(call);
      for (const check of checks) expect(head).toContain(check);
    };
    before(
      'public.fn_ca_horse_roster_seat_guard',
      'smarter_private.club_horse_seat_check(',
      't.union_id IS NULL AND c.union_id IS NULL',
      'NOT coalesce(c.is_platform,false)',
      "c.asset IS NOT DISTINCT FROM 'chips'",
      't.tournament_id IS NOT NULL'
    );
    before(
      'public.fn_note_human_seat_seen',
      'smarter_private.club_horses_follow_people(',
      "v.status = 'open'",
      't.tournament_id IS NULL AND t.union_id IS NULL'
    );
    before(
      'public.trg_fn_close_session_when_seat_vacated',
      'smarter_private.club_horse_lent(',
      "c.asset='diamonds'",
      't.union_id IS NULL',
      "v.status='open'"
    );
    before(
      'public.fn_ca_reject_automated_user_club_row',
      'smarter_private.club_horse_lent(',
      'fn_ca_house_board_allows_automation(v_club_id)',
      'NOT v_tournament_seat'
    );
  });

  it("nobody's leave waits for a Horse: the tables, the chairs and the bank are taken only if free", () => {
    const home = newest('smarter_private.club_horses_send_home');
    expect(home.match(/FOR NO KEY UPDATE/g)).toHaveLength(2);
    expect(home.match(/FOR NO KEY UPDATE SKIP LOCKED/g)).toHaveLength(2);
    expect(newest('smarter_private.club_horses_end_memberships')).toContain(
      'FOR NO KEY UPDATE SKIP LOCKED'
    );
    expect(newest('smarter_private.club_horses_follow_people')).toMatch(
      /EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/
    );
  });

  it('closing the club, asking to join a union and joining one all see them home', () => {
    expect(newest('public.fn_close_played_club')).toContain(
      "club_horses_stop(p_club_id, 'closing')"
    );
    expect(newest('smarter_private.club_horses_stop_on_application')).toContain(
      "club_horses_stop(NEW.club_id, 'union')"
    );
    expect(newest('public.fn_enforce_club_enters_union_empty')).toContain('club_horse_visits');
    expect(newest('smarter_private.club_bank_emptying_reason')).toContain('club_horse_visits');
  });
});

it('the stage is a row, and nothing but a migration moves it', () => {
  expect(newest('smarter_private.club_horses_stage_includes')).toContain('club_horse_stage');
  expect(newest('smarter_private.club_horses_club_refusal')).toContain(
    'club_horses_stage_includes'
  );
  for (const fn of ['public.fn_club_horses_set', 'public.fn_club_horses_arrive'])
    expect(newest(fn)).not.toContain('club_horse_stage');
});

/**
 * ONE SWITCH, AND ONE PERSON'S WORD (owner order, 2027-01-02). Moving the stage row is the emergency off, and Horses stand
 * on the word of whoever turned them on. tests/unit/oneSwitchStopsBorrowedHorses.pg.test.ts runs both.
 */
describe('what stops every Horse in a club', () => {
  it('the stage row does it itself, through the one function every other stop uses', () => {
    const { sql } = latestMigrationMatching(/CREATE TRIGGER club_horse_stage_moved/);
    expect(sql).toMatch(
      /CREATE TRIGGER club_horse_stage_moved AFTER UPDATE OR DELETE ON smarter_private\.club_horse_stage/
    );
    const moved = newest('smarter_private.club_horse_stage_moved');
    expect(moved).toContain("club_horses_stop(r.club_id, 'platform')");
    expect(moved).not.toContain('enabled = true'); // moving it back turns nobody on
  });

  it('every door that pays or seats a Horse asks one answer, and it knows who runs the club', () => {
    for (const fn of [
      'smarter_private.club_horse_may_borrow',
      'smarter_private.club_horse_seat_check',
      'public.fn_club_horses_arrive',
    ])
      expect(newest(fn)).toContain('smarter_private.club_horses_refusal(');
    const refusal = newest('smarter_private.club_horses_refusal');
    expect(refusal).toContain('club_horses_club_refusal(p_club)');
    expect(refusal).toContain('club_horses_word_broken(p_club)');
    const word = newest('smarter_private.club_horses_word_broken');
    expect(word).toContain('s.owner_when_set IS DISTINCT FROM c.owner_id');
    expect(word).toContain('fn_club_bank_role(c.id, s.updated_by)');
  });
});

/**
 * ITS SIT & GOS AND TOURNAMENTS (owner order, 2027-01-02). Whole events run on production's own schema in
 * scripts/ci/test-borrowed-horses-in-events-on-production-schema.py; this keeps the parts other work could drop.
 */
describe('a Horse in an event', () => {
  const arrive = () => newest('public.fn_club_horses_arrive_at_events');

  it('is a member on the accounting record before its entry is charged, or the event could never be finished', () => {
    const body = arrive();
    const known = body.indexOf('public.accounting_agreement_history');
    expect(body.slice(known, body.indexOf('LOOP', known))).toContain('a.observed_at <= now()');
    expect(known).toBeLessThan(body.indexOf('club_horse_lend('));
    // Named in one look with nothing lent, so the entry can only be paid in a later one.
    expect(
      body.indexOf('tournament_id, lent) VALUES (s.club_id, v_horse, t.id, 0)')
    ).toBeGreaterThan(body.indexOf('club_horse_lend('));
  });

  it('enters by the doors every Horse uses, on a loan that pays all of it', () => {
    const body = arrive();
    for (const door of ['fn_seat_horse_in_seat_first_game(', 'fn_register_horse_for_tournament('])
      expect(body.indexOf(door)).toBeGreaterThan(body.indexOf('club_horse_lend('));
    expect(body).toContain('the entry was not paid by the loan');
  });

  it('is asked for only by the engine, where a person is, inside both limits, behind its own stage', () => {
    const body = arrive();
    expect(body).toContain('fn_caller_is_engine() IS NOT TRUE');
    expect(body).toContain("hashtextextended('club-horses-arrive', 0)");
    expect(newest('public.fn_club_horses_arrive')).toContain(
      "hashtextextended('club-horses-arrive', 0)"
    );
    for (const part of [
      'club_horses_refusal(',
      'club_horse_events_stage_includes(',
      'club_horse_may_borrow(',
      's.max_horses',
    ])
      expect(body).toContain(part);
    expect(newest('smarter_private.club_horse_events')).toContain('q.first_at IS NOT NULL');
  });

  it('may hold its entry and chairs in that one event, and a loan for a table is not a loan for it', () => {
    expect(newest('public.fn_ca_reject_automated_user_club_row')).toContain(
      'NOT smarter_private.club_horse_lent_for(v_club_id, v_user_id, v_event)'
    );
  });

  it('holds nothing: a credit goes home where it lands, and a payment is never refused for it', () => {
    expect(newest('public.fn_ca_deleted_wallet_credit')).toContain(
      'smarter_private.club_horse_credited(NEW.club_id,NEW.user_id)'
    );
    const credited = newest('smarter_private.club_horse_credited');
    expect(credited).toContain('club_horse_goes_home(p_club, p_horse, NULL)');
    expect(credited).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
  });

  it('leaves what has not started whenever Horses are stopped, by the door everybody leaves by', () => {
    const stop = newest('smarter_private.club_horses_stop');
    expect(stop).toContain('club_horses_leave_events(p_club, NULL, 1000)');
    expect(stop.indexOf('club_horses_leave_events')).toBeLessThan(
      stop.indexOf('club_horses_end_memberships')
    );
    expect(newest('smarter_private.club_horses_leave_events')).toContain(
      'fn_ca_unregister_tournament_player_exact('
    );
  });
});

it('what the order replaced is no longer written down as the rule', () => {
  const record = readFileSync(
    join(__dirname, '..', 'docs/standalone-parity.d/whole.server.src.services.Horseany.json'),
    'utf8'
  );
  expect(record).not.toContain('Horses play only in Midway clubs');
});
