import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  allHome,
  ANN,
  bin,
  BOB,
  cashOut,
  CAT,
  CLUB,
  club,
  CO_OWNER,
  DEEP_STACK,
  DUEL,
  ENGINE,
  environment,
  HORSES,
  id,
  OTHER_CLUB,
  OTHER_TABLE,
  OWNER,
  pause,
  person,
  REAL_CLUB,
  SECOND,
  session,
  STRANGER,
  TABLE,
  UNION,
  type Club,
} from '../helpers/clubHorsesDb';

/**
 * AN OWNER OF A CLUB OUTSIDE EVERY UNION BORROWS HORSES (owner order, 2027-01-01), on real isolated PostgreSQL with
 * production's own bodies (tests/helpers/clubHorsesDb.ts) and the migration as shipped. A Horse is paid only by the club's
 * bank, never past the owner's limit; it sits only with a person; and every chip comes home.
 */

describe('who may turn Horses on', () => {
  it('an owner and a co-owner, in a club the stage includes, and nobody else', () => {
    const c = club();
    expect(c.state()).toMatchObject({ available: true, enabled: false, refusal: null, playing: 0 });
    expect(c.set(true, 3, 500, ANN)).toMatchObject({ success: false });
    expect(c.set(true, 0, 500)).toMatchObject({
      success: false,
      error: 'Choose From 1 To 12 Horses',
    });
    expect(c.set(true, 3, 0)).toMatchObject({ success: false });
    expect(c.set(true, 3, 500, CO_OWNER)).toMatchObject({
      success: true,
      enabled: true,
      max_horses: 3,
    });
    expect(
      c.engine(
        `SELECT actor_id, after_state->>'horses_max_chips' FROM public.audit_trail WHERE action = 'update_club_settings';`
      )
    ).toBe(`${CO_OWNER}|500`);
    // A real owner's club, while the stage is the certificate's own clubs.
    expect(c.set(true, 3, 500, ANN, REAL_CLUB)).toMatchObject({
      success: false,
      error: 'Horses Are Not Open To This Club Yet.',
    });
    expect(c.as(ANN, `public.fn_club_horses_state('${REAL_CLUB}')`)).toMatchObject({
      available: false,
    });
    c.engine(`UPDATE smarter_private.club_horse_stage SET stage = 'every_club';`);
    expect(c.set(true, 3, 500, ANN, REAL_CLUB)).toMatchObject({ success: true, enabled: true });
  });

  it('a suspended co-owner cannot, and cannot read it', () => {
    const c = club();
    c.engine(`UPDATE public.club_members SET status = 'suspended' WHERE user_id = '${CO_OWNER}';`);
    expect(c.set(true, 3, 500, CO_OWNER)).toMatchObject({ success: false });
    expect(c.as(CO_OWNER, `public.fn_club_horses_state('${CLUB}')`)).toMatchObject({
      success: false,
      available: false,
    });
  });

  it('before the stage row exists no club has Horses', () => {
    const c = club();
    c.engine(`DELETE FROM smarter_private.club_horse_stage;`);
    expect(c.set(true)).toMatchObject({ success: false });
  });
});

describe('a Horse joins a person', () => {
  it('borrows from this club, sits, plays, and brings every chip home', () => {
    const c = club();
    const chips = c.chips();
    expect(c.arrive().seated).toEqual([]);
    c.set(true, 3, 1000);
    expect(c.arrive().seated).toEqual([]); // nobody is there
    c.sit(ANN, 1);
    const [came] = c.arrive().seated;
    expect(came).toMatchObject({ club_id: CLUB, table_id: TABLE, buy_in: 200 });
    expect(c.state()).toMatchObject({
      playing: 1,
      chips_out: 200,
      at_risk: 200,
      result: 0,
      bank: 9800,
    });
    expect(c.members()).toBe(1);
    // No Midway flag on a borrowed Horse's row, and the check that compares the two still reads as agreed.
    expect(
      c.engine(`SELECT bool_or(is_bot) FROM public.club_members WHERE club_id = '${CLUB}';`)
    ).toBe('f');
    expect(c.engine(`SELECT memberships FROM public.fn_bot_flag_disagreement();`)).toBe('0');
    expect(c.unexplained()).toBe('');
    c.wins(ANN, came.horse_id, 60);
    expect(c.state()).toMatchObject({ result: -60 });
    c.leave(came.horse_id);
    expect(c.state()).toMatchObject({
      playing: 0,
      chips_out: 0,
      result: -60,
      at_risk: 60,
      bank: 9940,
    });
    allHome(c, chips);
    // It is a regular: the next visit is the same Horse, back through the same membership.
    c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
    expect(c.arrive().seated[0].horse_id).toBe(came.horse_id);
    c.wins(came.horse_id, ANN, 100);
    c.leave(came.horse_id);
    expect(c.state()).toMatchObject({ result: 40, at_risk: 0, bank: 10040 });
    allHome(c, chips);
  });

  it("comes at a person's pace and leaves a chair for one", () => {
    const c = club();
    c.set(true, 12, 5000);
    c.engine(
      `SELECT public.atomic_table_buyin('${ANN}','${TABLE}',1,200,false,NULL,gen_random_uuid());`
    );
    expect(c.arrive().seated).toEqual([]); // she has only just sat down
    c.engine(`UPDATE public.table_seats SET joined_at = now() - interval '10 minutes';`);
    expect(c.arrive().seated).toHaveLength(1);
    expect(JSON.parse(c.engine(`SELECT public.fn_club_horses_arrive();`)).seated).toEqual([]); // not two at once
    for (let i = 0; i < 6; i++) c.arrive();
    expect(c.seated()).toHaveLength(4); // six chairs, one person, one always open
    c.sit(
      BOB,
      Number(
        c.engine(
          `SELECT min(g) FROM generate_series(1,6) g WHERE g NOT IN (SELECT seat_number FROM public.table_seats WHERE left_at IS NULL);`
        )
      )
    );
    expect(c.arrive().seated).toEqual([]);
    expect(c.leaving()).toBe(1); // the table is full of people and Horses: one Horse gives its chair up
    c.sweep();
    expect(c.seated()).toHaveLength(3);
  });

  it('plays heads up, and gives the chair to a person who is waiting for it', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1, DUEL);
    expect(c.arrive().seated).toHaveLength(1);
    c.arrive();
    expect(c.leaving()).toBe(0);
    c.engine(
      `INSERT INTO public.table_waitlist(table_id, user_id, status) VALUES ('${DUEL}','${BOB}','waiting');`
    );
    c.arrive();
    expect(c.leaving()).toBe(1);
  });

  it('is never a Horse that is playing, booked, on loan elsewhere, or not named by the engine', () => {
    const c = club();
    c.set(true);
    c.set(true, 3, 1000, OWNER, OTHER_CLUB);
    c.sit(ANN, 1);
    c.sit(BOB, 1, OTHER_TABLE);
    const only = `ARRAY['${HORSES[0]}']::uuid[]`;
    const first = c.arrive(only).seated;
    expect(first).toHaveLength(1);
    expect(c.arrive(only).seated).toEqual([]);
    expect(c.engine(`SELECT count(*) FROM smarter_private.club_horse_visits;`)).toBe('1');
    expect(
      c.refusal(`SELECT smarter_private.club_horse_lend('${OTHER_CLUB}','${first[0].horse_id}','${OTHER_TABLE}',200);
                 SELECT smarter_private.club_horse_lend('${CLUB}','${first[0].horse_id}','${TABLE}',200);`)
    ).toContain('club_horse_visits_one_open');
    c.engine(`INSERT INTO public.tournaments(id, name, status) VALUES ('${id(301)}','Nightly','REGISTERING');
              INSERT INTO public.tournament_players(tournament_id, user_id, status) VALUES ('${id(301)}','${HORSES[1]}','registered');`);
    expect(c.arrive(`ARRAY['${HORSES[1]}']::uuid[]`).seated).toEqual([]);
    expect(c.arrive(`ARRAY['${HORSES[2]}']::uuid[]`).seated).toHaveLength(1);
  });
});

describe('the limit', () => {
  it('counts chips out and chips lost, and winnings never raise it', () => {
    const c = club();
    const chips = c.chips();
    c.set(true, 12, 500);
    c.sit(ANN, 1);
    c.arrive();
    c.arrive();
    expect(c.arrive().seated).toEqual([]); // 400 out; a third would be 600
    expect(c.state()).toMatchObject({ playing: 2, at_risk: 400, waiting_for: 'limit' });
    const [loser, winner] = c.seated();
    c.wins(ANN, loser, 200);
    c.leave(loser);
    expect(c.state()).toMatchObject({ at_risk: 400, chips_out: 200 });
    expect(c.arrive().seated).toEqual([]);
    c.wins(winner, ANN, 150);
    c.leave(winner);
    expect(c.state()).toMatchObject({ result: -50, at_risk: 50 });
    allHome(c, chips);
  });

  it('holds when two buy-ins arrive in the same moment', async () => {
    const c = club();
    c.set(true, 12, 300);
    c.sit(ANN, 1);
    c.sit(BOB, 1, SECOND);
    const lend = (horse: string, table: string, hold: string) =>
      new Promise<string>((done) => {
        const child = spawn(`${bin}/psql`, ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'], {
          env: environment(c.db),
        });
        let said = '';
        child.stdout.on('data', (part) => (said += part));
        child.stderr.on('data', (part) => (said += part));
        child.on('close', () => done(said));
        child.stdin
          .end(`${ENGINE}BEGIN; SELECT smarter_private.club_horse_lend('${CLUB}','${horse}','${table}',200);
          SELECT public.atomic_table_buyin('${horse}','${table}',3,200,false,'${CLUB}',gen_random_uuid());
          ${hold} COMMIT; SELECT 'seated';`);
      });
    const first = lend(HORSES[0], TABLE, 'SELECT pg_sleep(1.5);');
    await new Promise((done) => setTimeout(done, 500));
    const answers = [await lend(HORSES[1], SECOND, ''), await first];
    expect(answers[1]).toContain('seated');
    expect(answers[0]).toContain('CLUB_HORSE_LIMIT');
    expect(c.state()).toMatchObject({ playing: 1, at_risk: 200, bank: 9800 });
  });

  it('a rebuy is paid inside it and refused past it', () => {
    const c = club();
    const chips = c.chips();
    c.set(true, 3, 450);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    const rebuy = (n: number) =>
      JSON.parse(
        c.engine(
          `SELECT public.fn_horse_fund_from_treasury('${TABLE}','${horse}',200,'${id(400 + n)}');`
        )
      );
    c.wins(ANN, horse, 200);
    expect(rebuy(1)).toMatchObject({ success: true, treasury_amount: 200, new_stack: 200 });
    expect(rebuy(1)).toMatchObject({ success: true, replayed: true });
    expect(c.state()).toMatchObject({ chips_out: 400, at_risk: 400, result: -200, bank: 9600 });
    c.wins(ANN, horse, 200);
    expect(rebuy(2)).toMatchObject({
      success: false,
      error: 'insufficient club treasury',
      reason: 'club_horse_limit',
    });
    expect(c.bank()).toBe(9600);
    c.set(false);
    expect(rebuy(3)).toMatchObject({ success: false });
    c.sweep();
    expect(c.state()).toMatchObject({ result: -400 });
    allHome(c, chips);
  });

  it('a bank with nothing left lends nothing, and says so', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.engine(`UPDATE public.clubs SET chip_treasury = 150 WHERE id = '${CLUB}';`);
    expect(c.arrive().seated).toEqual([]);
    expect(c.state()).toMatchObject({ waiting_for: 'bank', bank: 150 });
  });

  it('no other door pays a Horse: not the cashier, not a top up, not the treasury seat', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    expect(
      c.refusal(
        `INSERT INTO public.chip_transactions(club_id, to_user_id, amount, transaction_type) VALUES ('${CLUB}','${horse}',50,'club_bank_send');`
      )
    ).toContain('The Bank Already Pays For Your Horses');
    expect(c.refusal(`SELECT public.fn_seed_horses_to_floor('${CLUB}', 1000);`)).toContain(
      'CLUB_HORSE_OWN_DOOR'
    );
    expect(
      c.refusal(`SELECT set_config('app.money_path','fn_horse_seat_from_treasury',false);
        INSERT INTO public.table_seats(table_id, user_id, seat_number, stack) VALUES ('${SECOND}','${horse}',3,200);`)
    ).toContain('CLUB_HORSE');
  });
});

describe('no Horse-only game, whatever engine is running', () => {
  it('a Horse nobody borrowed has no chair, and a borrowed one has none without a person', () => {
    const c = club();
    c.set(true);
    const sit = (horse: string, table: string) =>
      c.refusal(
        `INSERT INTO public.table_seats(table_id, user_id, seat_number, stack) VALUES ('${table}','${horse}',4,0);`
      );
    c.sit(ANN, 1);
    expect(sit(HORSES[5], TABLE)).toContain('AUTOMATED_PLAYER_HOUSE_BOARD_ONLY');
    const horse = c.arrive().seated[0].horse_id;
    expect(sit(horse, SECOND)).toContain('CLUB_HORSE_NEEDS_A_PERSON');
    expect(sit(horse, OTHER_TABLE)).toContain('AUTOMATED_PLAYER_HOUSE_BOARD_ONLY');
  });

  it('the last person leaves and every Horse is asked to go, in that same moment', () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.arrive();
    c.sit(BOB, 6);
    c.leave(ANN);
    expect(c.leaving()).toBe(0);
    c.leave(BOB);
    expect(c.leaving()).toBe(2);
    c.sweep();
    allHome(c, chips);
  });

  it('a person who only sits out is waited for by one Horse, which cannot be dealt alone', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.arrive();
    c.engine(`UPDATE public.table_seats SET is_sitting_out = true WHERE user_id = '${ANN}';`);
    expect(c.leaving()).toBe(1);
    c.sweep();
    expect(c.seated()).toHaveLength(1);
    expect(c.arrive().seated).toEqual([]);
    c.engine(`UPDATE public.table_seats SET is_sitting_out = false WHERE user_id = '${ANN}';`);
    expect(c.arrive().seated).toHaveLength(1);
  });
});

describe('off means off', () => {
  it('during a hand: nobody new, the hand is finished, and the chips come home with the winnings', () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.arrive();
    const [one, two] = c.seated();
    expect(c.set(false)).toMatchObject({ success: true, enabled: false, playing: 2 });
    expect(c.leaving()).toBe(2);
    expect(
      c.engine(`SELECT count(*) FROM public.seat_departure_requests WHERE leave_mode = 'forced';`)
    ).toBe('2');
    expect(c.arrive().seated).toEqual([]);
    c.wins(one, ANN, 90);
    c.wins(one, two, 40);
    // A big win owes hands before a player may leave; the owner's switch is not held by it.
    c.engine(
      `UPDATE public.cash_player_session SET hr_big_win_required = 20, hr_big_win_played = 0, hr_engine_ack = true;`
    );
    c.sweep();
    expect(c.state()).toMatchObject({ enabled: false, result: 90, bank: 10090 });
    allHome(c, chips);
  });

  it("the fleet's own rotation ends a visit exactly as the owner's off does", () => {
    const end = (how: (c: Club, horse: string) => void) => {
      const c = club();
      const chips = c.chips();
      c.set(true);
      c.sit(ANN, 1);
      const horse = c.arrive().seated[0].horse_id;
      c.wins(ANN, horse, 30);
      how(c, horse);
      c.sweep();
      c.arrive(`'{}'::uuid[]`); // named nobody, so nobody new comes
      const visits = c.engine(
        `SELECT status, lent, returned, late_returned FROM smarter_private.club_horse_visits;`
      );
      const member = c.engine(`SELECT membership_lifecycle_status, chip_balance, promo_balance
        FROM public.club_members WHERE user_id = '${horse}';`);
      allHome(c, chips);
      const { playing, chips_out, result, bank } = c.state();
      return { visits, member, playing, chips_out, result, bank };
    };
    // What HorseSessionRotator does: leaveTable, which asks for the chair (voluntary) and cashes it out at the hand's end.
    const rotated = end((c, horse) =>
      c.engine(`SELECT public.fn_request_seat_departure(user_id, table_id, seat_number, occupancy_id, 'voluntary')
                  FROM public.table_seats WHERE user_id = '${horse}' AND left_at IS NULL;`)
    );
    const off = end((c) => void c.set(false));
    expect(rotated).toEqual(off);
    expect(rotated).toMatchObject({ playing: 0, chips_out: 0, result: -30, bank: 9970 });
    expect(rotated.visits).toBe('closed|200.00|170.00|0');
  });

  it('the platform on its break: nothing is lent, off is still off, and the Horses go when play resumes', () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.engine(`UPDATE public.the_break SET frozen = true;`);
    expect(c.arrive()).toMatchObject({ seated: [], held: true });
    expect(c.set(false)).toMatchObject({ success: true, enabled: false });
    c.engine(`UPDATE public.the_break SET frozen = false;`);
    c.arrive();
    c.sweep();
    allHome(c, chips);
  });

  it('a busy bank holds nobody up and strands no chip: the floor takes them home at its next look', async () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    const holder = spawn(`${bin}/psql`, ['-X', '-q'], { env: environment(c.db) });
    holder.stdin.end(
      `BEGIN; SELECT 1 FROM public.clubs WHERE id = '${CLUB}' FOR UPDATE; SELECT pg_sleep(2); COMMIT;`
    );
    await new Promise((done) => setTimeout(done, 600));
    c.leave(horse); // not refused and not held up: its chips are still counted as out
    expect(c.seated()).toEqual([]);
    expect(c.state()).toMatchObject({ playing: 1, chips_out: 200, at_risk: 200 });
    c.arrive(`'{}'::uuid[]`); // still busy
    expect(c.state()).toMatchObject({ playing: 1, chips_out: 200 });
    await new Promise((done) => holder.on('close', done));
    allHome(c, chips);
  });

  it('a club whose setting is being changed is skipped alone: the other club still gets its Horse', async () => {
    // The clubs are taken in a fresh order each time, so the busy one comes both first and last over these rounds.
    for (let round = 0; round < 6; round++) {
      const c = club();
      const chips = c.chips();
      c.set(true);
      c.set(true, 3, 1000, OWNER, OTHER_CLUB);
      c.sit(ANN, 1);
      c.sit(BOB, 1, OTHER_TABLE);
      const holder = spawn(`${bin}/psql`, ['-X', '-q', '-At'], { env: environment(c.db) });
      const held = new Promise((done) => holder.stdout.once('data', done));
      holder.stdin.write(
        `BEGIN; SELECT 1 FROM smarter_private.club_horse_settings WHERE club_id = '${CLUB}' FOR UPDATE;\n`
      );
      await held;
      const first = c.arrive();
      expect(first.seated.map((s: { club_id: string }) => s.club_id)).toEqual([OTHER_CLUB]);
      expect(first.refused).toEqual([
        { club_id: CLUB, error: 'canceling statement due to lock timeout' },
      ]);
      expect(c.chips()).toBe(chips);
      expect(c.unexplained()).toBe('');
      const closed = new Promise((done) => holder.on('close', done));
      holder.stdin.end('COMMIT;\n');
      await closed;
      // The next cycle asks again, and the club that was busy gets its own.
      expect(c.arrive().seated.map((s: { club_id: string }) => s.club_id)).toContain(CLUB);
    }
  }, 60_000);

  it('a late credit after the Horse has gone still reaches the bank', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    const credit = (amount: number) =>
      c.engine(`BEGIN;
      SELECT public.fn_ca_declare_ledger('refund','table_stack','${TABLE}');
      UPDATE public.club_members SET chip_balance = chip_balance + ${amount} WHERE user_id = '${horse}' AND club_id = '${CLUB}';
      COMMIT;`);
    c.leave(horse);
    credit(2); // before the floor has looked again: it goes home with the membership
    c.arrive(`'{}'::uuid[]`);
    expect(c.bank()).toBe(10002);
    expect(c.members()).toBe(0);
    credit(10.34);
    expect(c.bank()).toBe(10012.34);
    expect(c.state()).toMatchObject({ result: 12.34, playing: 0 });
    expect(c.members()).toBe(0);
    expect(c.unexplained()).toBe('');
    // The weekly rakeback close reads this row to balance a credit that has already moved on.
    expect(
      c.engine(
        `SELECT sum(amount) FROM public.ca_horse_club_split_late_returns WHERE horse_id = '${horse}';`
      )
    ).toMatch(/^12\.34/);
  });

  it('inside a hand a busy bank is never waited for: the table banks it at its next step', async () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    const holder = spawn(`${bin}/psql`, ['-X', '-q'], { env: environment(c.db) });
    holder.stdin.end(
      `BEGIN; SELECT 1 FROM public.clubs WHERE id = '${CLUB}' FOR UPDATE; SELECT pg_sleep(2); COMMIT;`
    );
    await new Promise((done) => setTimeout(done, 600));
    c.engine(`BEGIN;
      UPDATE public.club_members SET chip_balance = chip_balance WHERE user_id = '${horse}';
      SELECT public.fn_cashout_seat_occupancy(user_id, table_id, seat_number, occupancy_id, 'voluntary')
        FROM public.table_seats WHERE user_id = '${horse}' AND left_at IS NULL;
      SELECT set_config('app.ledger_category','settlement',true), set_config('app.ledger_counterparty','table_stack',true),
             set_config('app.ledger_idempotency_key','late_seat_settle:x',true), set_config('app.ledger_counterparty_entity','${TABLE}',true);
      COMMIT;`);
    expect(c.engine(`SELECT count(*) FROM public.hand_wallet_return_pending;`)).toBe('1');
    expect(c.state()).toMatchObject({ playing: 1, chips_out: 200 }); // still counted until it is banked
    await new Promise((done) => holder.on('close', done));
    c.engine(`SELECT public.fn_ca_bank_pending_wallet_returns('${TABLE}');`);
    expect(c.engine(`SELECT count(*) FROM public.hand_wallet_return_pending;`)).toBe('0');
    allHome(c, chips);
  });

  it('promo chips a Horse was given go back to the promo bank', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    c.engine(`SELECT set_config('app.ledger_autoskip_club_members','1',false);
      UPDATE public.club_members SET promo_balance = 25 WHERE user_id = '${horse}';`);
    const chips = c.chips();
    c.leave(horse);
    expect(c.engine(`SELECT promo_balance FROM public.clubs WHERE id = '${CLUB}';`)).toBe('25.00');
    allHome(c, chips);
  });
});

describe('a club is never stuck with Horses in it', () => {
  it('asking to join a union sends them home, and the join waits for the last of them', () => {
    const c = club();
    const chips = c.chips();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    const join = `INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${UNION}','${CLUB}');`;
    c.engine(
      `INSERT INTO public.union_applications(union_id, club_id, status) VALUES ('${UNION}','${CLUB}','pending');`
    );
    expect(c.state()).toMatchObject({ enabled: false, stopped_reason: 'union' });
    expect(c.set(true)).toMatchObject({ success: false });
    expect(c.refusal(join)).toContain("This Club's Horses Are Still Out With Its Chips");
    c.sweep();
    allHome(c, chips);
    // From here the club's own chips are all that is in the way, as for any club.
    expect(c.refusal(join)).toContain('This Club Still Holds Chips');
  });

  it('the door into a union refuses a club with a Horse out by itself, whatever the list of reasons says', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    // No application was made, and the list an owner reads before asking says nothing about Horses.
    c.engine(`CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid) RETURNS jsonb
      LANGUAGE sql STABLE AS $f$ SELECT '[]'::jsonb $f$;`);
    expect(
      c.refusal(`INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${UNION}','${CLUB}');`)
    ).toContain("This Club's Horses Are Still Out With Its Chips");
    // Its chair is empty, its visit is over, and a credit came before its membership had ended.
    c.leave(c.seated()[0]);
    c.engine(`BEGIN; SELECT public.fn_ca_declare_ledger('refund','table_stack','${TABLE}');
      UPDATE public.club_members SET chip_balance = chip_balance + 3 WHERE user_id IN (SELECT horse_id FROM smarter_private.club_horse_visits); COMMIT;`);
    expect(c.state()).toMatchObject({ playing: 0 });
    expect(
      c.refusal(`INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${UNION}','${CLUB}');`)
    ).toContain("This Club's Horses Are Still Out With Its Chips");
  });

  it('a club that may no longer have Horses loses them without being asked', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.engine(`UPDATE public.clubs SET status = 'suspended' WHERE id = '${CLUB}';`);
    expect(c.arrive().seated).toEqual([]);
    expect(c.leaving()).toBe(1);
    expect(c.state()).toMatchObject({ enabled: false, stopped_reason: 'club' });
  });

  it('the club bank cannot be emptied while a Horse is out with its chips', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    const why = () => c.engine(`SELECT smarter_private.club_bank_emptying_reason('${CLUB}');`);
    expect(why()).toContain('Your Horses Still Have Chips From The Bank');
    c.set(false);
    c.sweep();
    c.arrive(`'{}'::uuid[]`);
    c.engine(
      `CREATE OR REPLACE FUNCTION public.fn_club_settlement_frozen(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';`
    );
    expect(why()).toContain('Accounting Is Being Closed'); // its own questions, from here on
  });

  it('closing the club sends them home first, then closes', () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.leave(ANN);
    const close = () => c.as(OWNER, `public.fn_close_played_club('${CLUB}','River',NULL)`);
    expect(c.engine(`SELECT smarter_private.played_club_close_reason('${CLUB}');`)).not.toContain(
      'Seated'
    );
    expect(close()).toMatchObject({
      success: false,
      error: expect.stringContaining('Your Horses Are Finishing Their Hand'),
    });
    c.sweep();
    c.engine(
      `SELECT set_config('app.ledger_autoskip_club_members','1',false); UPDATE public.club_members SET chip_balance = 0 WHERE club_id = '${CLUB}';`
    );
    expect(close()).toMatchObject({ success: true, chips_retired: 10000 });
  });
});

describe("a person's own leave is never refused or held up because of a Horse", () => {
  it("with the bank busy, the setting busy and the Horse in somebody else's hands", async () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    const hold = session(
      c,
      `BEGIN; SELECT 1 FROM public.clubs WHERE id = '${CLUB}' FOR UPDATE;
       SELECT 1 FROM smarter_private.club_horse_settings FOR UPDATE;
       SELECT 1 FROM public.table_seats WHERE user_id = '${horse}' FOR UPDATE; SELECT pg_sleep(4); COMMIT;`
    );
    await pause(700);
    const left = await session(c, ENGINE + cashOut(ANN));
    expect(left.said).not.toMatch(/ERROR/);
    expect(left.ms).toBeLessThan(2000);
    expect(
      c.engine(
        `SELECT count(*) FROM public.table_seats WHERE user_id = '${ANN}' AND left_at IS NULL;`
      )
    ).toBe('0');
    await hold;
    c.arrive();
    expect(c.leaving()).toBe(1); // the chair that was busy is asked at the next look
  });

  it('whatever goes wrong with the Horse is said, and the person has still left', async () => {
    const c = club();
    c.set(true);
    c.sit(ANN, 1);
    c.arrive();
    c.engine(`CREATE OR REPLACE FUNCTION smarter_private.club_horses_send_home(p_club uuid, p_table uuid, p_count integer)
      RETURNS integer LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''broken''; END';`);
    const left = await session(c, ENGINE + cashOut(ANN));
    expect(left.said).toContain('were not asked to leave');
    expect(left.said).not.toMatch(/ERROR/);
  });

  it('a person leaving, an arrival and the owner pressing off, at once, again and again: no deadlock', async () => {
    const c = club();
    const chips = c.chips();
    for (let round = 0; round < 12; round++) {
      c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
      c.set(true, 3, 100000);
      c.sit(ANN, 1);
      c.arrive();
      if (round % 2) c.sit(BOB, 6);
      c.engine(
        `UPDATE smarter_private.club_horse_visits SET opened_at = opened_at - interval '10 minutes';`
      );
      const [horse] = c.seated();
      const [leaver, arrival, off, home] = await Promise.all([
        session(c, ENGINE + cashOut(ANN)),
        session(c, `${ENGINE}SELECT public.fn_club_horses_arrive();`),
        session(
          c,
          `${person(OWNER)}SELECT public.fn_club_horses_set('${CLUB}', false, 3, 100000);`
        ),
        session(c, ENGINE + cashOut(horse)),
      ]);
      // The arrival too: a busy club is one it skips and names, never an error of the whole call.
      for (const { said: words } of [leaver, arrival, off, home])
        expect(words).not.toMatch(/deadlock|ERROR/);
      expect(c.state()).toMatchObject({ enabled: false });
      c.arrive();
      c.sweep();
      if (round % 2) c.leave(BOB);
      allHome(c, chips);
    }
  }, 60_000);
});

describe('a union table, the Diamond Arena and a person in a tournament never reach any of it', () => {
  const [ARENA, HUB] = [id(110), 'fade0000-0000-0000-0000-000000000001'];
  const [UNION_TABLE, ARENA_TABLE, EVENT_TABLE, EVENT] = [id(210), id(211), id(212), id(310)];
  const estate = () => {
    const c = club();
    c.set(true);
    c.sit(CAT, 1);
    c.arrive(); // one Horse really is on loan here, so nothing below is quiet only because nobody is
    c.engine(`SET session_replication_role = replica;
      INSERT INTO public.unions(id, name, owner_id) VALUES ('${HUB}','Midway','${STRANGER}');
      INSERT INTO public.clubs(id, name, owner_id, chip_treasury, union_id, is_union, asset, is_platform) VALUES
        ('${HUB}','Midway Union','${STRANGER}',0,'${HUB}',true,'chips',false),
        ('${DEEP_STACK}','Deep Stack Society','${STRANGER}',9000,'${HUB}',false,'chips',false),
        ('${ARENA}','Diamond Arena','${STRANGER}',0,NULL,false,'diamonds',true);
      INSERT INTO public.union_clubs(union_id, club_id) VALUES ('${HUB}','${DEEP_STACK}');
      INSERT INTO public.club_members(club_id, user_id, role, status, chip_balance, is_bot) VALUES
        ('${DEEP_STACK}','${HORSES[10]}','player','active',500,true), ('${DEEP_STACK}','${BOB}','player','active',500,false),
        ('${ARENA}','${HORSES[11]}','player','active',0,true);
      INSERT INTO public.tournaments(id, club_id, name, status) VALUES ('${EVENT}','${CLUB}','Nightly','RUNNING');
      INSERT INTO public.tables(id, club_id, union_id, tournament_id, name, status, small_blind, big_blind, min_buy_in, max_buy_in, max_players, game_variant) VALUES
        ('${UNION_TABLE}','${HUB}','${HUB}',NULL,'Midway','waiting',1,2,80,200,6,'nlh'),
        ('${ARENA_TABLE}','${ARENA}',NULL,NULL,'Arena','waiting',1,2,80,200,6,'nlh'),
        ('${EVENT_TABLE}','${CLUB}',NULL,'${EVENT}','Event','running',1,2,80,200,6,'nlh');
      SET session_replication_role = origin;`);
    // Every function of this feature now fails the moment it is called.
    c.engine(`DO $p$ DECLARE f record; BEGIN
      FOR f IN SELECT p.oid, p.proname, pg_get_function_arguments(p.oid) a, pg_get_function_result(p.oid) r FROM pg_proc p
                WHERE p.pronamespace = 'smarter_private'::regnamespace AND p.proname ~ '^club_horse' LOOP
        EXECUTE format('CREATE OR REPLACE FUNCTION smarter_private.%I(%s) RETURNS %s LANGUAGE plpgsql AS $b$BEGIN RAISE EXCEPTION ''REACHED %s''; END$b$',
          f.proname, f.a, f.r, f.proname);
      END LOOP; END $p$;`);
    return c;
  };
  const sit = (who: string, table: string, seat: number, where: string) =>
    `INSERT INTO public.table_seats(table_id, user_id, club_id, seat_number, stack) VALUES ('${table}','${who}','${where}',${seat},100);`;
  const sitOut = (who: string, table: string) =>
    `UPDATE public.table_seats SET is_sitting_out = true WHERE user_id = '${who}' AND table_id = '${table}';
     UPDATE public.table_seats SET is_sitting_out = false, leave_pending = true WHERE user_id = '${who}' AND table_id = '${table}';`;

  it('the trap is real: the same chair in a club outside a union falls into it', () => {
    const c = estate();
    expect(c.refusal(sit(HORSES[12], TABLE, 4, CLUB))).toContain('REACHED');
    expect(
      c.refusal(`UPDATE public.table_seats SET is_sitting_out = true WHERE user_id = '${CAT}';`)
    ).toContain('REACHED');
  });

  it('a union table: a Horse and a person sit, sit out, rebuy and leave', () => {
    const c = estate();
    for (const [who, seat] of [
      [HORSES[10], 2],
      [BOB, 3],
    ] as const)
      c.engine(sit(who, UNION_TABLE, seat, DEEP_STACK));
    c.engine(`UPDATE public.table_seats SET stack = 0 WHERE user_id = '${HORSES[10]}';
      UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '${HORSES[10]}' AND club_id = '${DEEP_STACK}';`);
    expect(
      JSON.parse(
        c.engine(
          `SELECT public.fn_horse_fund_from_treasury('${UNION_TABLE}','${HORSES[10]}',200,'${id(450)}');`
        )
      )
    ).toMatchObject({ success: true });
    for (const who of [HORSES[10], BOB]) {
      c.engine(sitOut(who, UNION_TABLE));
      c.engine(cashOut(who));
    }
    expect(
      c.engine(
        `SELECT count(*) FROM public.table_seats WHERE table_id = '${UNION_TABLE}' AND left_at IS NULL;`
      )
    ).toBe('0');
    // A late prize on a Horse that left a Midway club keeps its own way home too.
    c.engine(`SELECT set_config('app.club_membership_lifecycle_write','depart',false);
      UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '${HORSES[10]}' AND club_id = '${DEEP_STACK}';
      UPDATE public.club_members SET membership_lifecycle_status = 'departed', status = 'suspended', is_active = false, departed_at = now()
       WHERE user_id = '${HORSES[10]}' AND club_id = '${DEEP_STACK}';
      UPDATE public.club_members SET chip_balance = 7 WHERE user_id = '${HORSES[10]}' AND club_id = '${DEEP_STACK}';`);
  });

  it('the Diamond Arena: its Horses keep sitting beside people, and both leave', () => {
    const c = estate();
    // The live row, read on 2027-01-01: asset diamonds, is_platform, no union, not a union.
    expect(c.engine(`SELECT public.fn_ca_house_board_allows_automation('${ARENA}');`)).toBe('t');
    for (const [who, seat] of [
      [HORSES[11], 2],
      [HORSES[13], 3],
      [BOB, 4],
    ] as const)
      c.engine(sit(who, ARENA_TABLE, seat, ARENA));
    for (const who of [HORSES[11], HORSES[13], BOB]) {
      c.engine(sitOut(who, ARENA_TABLE));
      c.engine(
        `UPDATE public.table_seats SET left_at = now() WHERE user_id = '${who}' AND table_id = '${ARENA_TABLE}';`
      );
    }
  });

  it('a person in a tournament, even in a club that has Horses on loan', () => {
    const c = estate();
    c.engine(sit(BOB, EVENT_TABLE, 2, CLUB));
    c.engine(sitOut(BOB, EVENT_TABLE));
    c.engine(
      `UPDATE public.table_seats SET left_at = now() WHERE user_id = '${BOB}' AND table_id = '${EVENT_TABLE}';`
    );
    // Since 2027-01-02 a Horse may be lent for one event, so here alone it is asked whether it was lent for this one.
    expect(c.refusal(sit(HORSES[14], EVENT_TABLE, 3, CLUB))).toContain(
      'REACHED club_horse_lent_for'
    );
  });
});

it('a browser can neither lend, nor ask for arrivals, nor read the books', () => {
  const c = club();
  expect(
    c.engine(`SELECT bool_or(has_function_privilege(r, p.oid, 'EXECUTE')) FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r
       WHERE p.proname = 'fn_club_horses_arrive' OR (p.pronamespace = 'smarter_private'::regnamespace AND p.proname LIKE 'club_horse%');`)
  ).toBe('f');
  expect(
    c.engine(`SELECT bool_or(has_table_privilege(r, 'smarter_private.' || t, 'SELECT')) FROM unnest(ARRAY['anon','authenticated','service_role']) r,
       unnest(ARRAY['club_horse_stage','club_horse_settings','club_horse_visits']) t;`)
  ).toBe('f');
});

it('a Horse nobody lent for an event is refused its entry and its chair, and a cash loan is not one', () => {
  const c = club();
  c.set(true);
  c.sit(CAT, 1);
  c.arrive();
  const [lent] = c.seated();
  const [event, table] = [id(311), id(213)];
  c.engine(`SET session_replication_role = replica;
    INSERT INTO public.tournaments(id, club_id, name, status) VALUES ('${event}','${CLUB}','Nightly','REGISTERING');
    INSERT INTO public.tables(id, club_id, tournament_id, name, status, small_blind, big_blind, min_buy_in, max_buy_in, max_players, game_variant)
      VALUES ('${table}','${CLUB}','${event}','Event','running',1,2,80,200,6,'nlh');
    SET session_replication_role = origin;`);
  for (const who of [lent, HORSES[14]])
    expect(
      c.refusal(
        `INSERT INTO public.table_seats(table_id, user_id, club_id, seat_number, stack) VALUES ('${table}','${who}','${CLUB}',3,100);`
      )
    ).toContain('AUTOMATED_PLAYER_HOUSE_BOARD_ONLY');
});
