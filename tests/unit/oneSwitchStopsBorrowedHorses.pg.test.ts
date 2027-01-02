import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  allHome,
  ANN,
  bin,
  BOB,
  CAT,
  CLUB,
  club,
  CO_OWNER,
  environment,
  HORSES,
  id,
  OTHER_CLUB,
  OTHER_TABLE,
  OWNER,
  person,
  REAL_CLUB,
  SECOND,
  STRANGER,
  TABLE,
  UNION,
  type Club,
} from '../helpers/clubHorsesDb';
import { latestMigrationMatching } from '../helpers/latestMigration';
import { migration, statement } from '../../scripts/ops/club-horses-emergency.mjs';

/**
 * ONE SWITCH STOPS BORROWED HORSES EVERYWHERE, AND THEY FOLLOW WHO RUNS THE CLUB (owner order, 2027-01-02), on real
 * PostgreSQL with production's own bodies. Nothing here calls the engine's floor unless it says so: the row, and the role,
 * must be enough by themselves.
 */
const [CERT_CLUB, CERT_TABLE, CERT_OWNER, DEE] = [id(105), id(205), id(7), id(8)];

const EVERY_CLUB = `UPDATE smarter_private.club_horse_stage SET stage = 'every_club';`;

/** Three real clubs and the certificate's own, each with a person and Horses at a table. */
const estate = () => {
  const c = club();
  c.engine(`${EVERY_CLUB}
    UPDATE public.profiles SET email = 'owner@example.test' WHERE id = '${OWNER}';
    UPDATE public.profiles SET email = 'ca-customization-cert-postdeploy-standing-owner@example.invalid' WHERE id = '${CERT_OWNER}';
    INSERT INTO public.clubs(id, name, owner_id, chip_treasury) VALUES ('${CERT_CLUB}','Certificate','${CERT_OWNER}',5000);
    SELECT set_config('app.club_membership_source','join_club',false) \\g /dev/null
    INSERT INTO public.club_members(club_id, user_id, role, status) VALUES ('${CERT_CLUB}','${CERT_OWNER}','owner','active'), ('${CERT_CLUB}','${DEE}','player','active');
    SELECT set_config('app.ledger_autoskip_club_members','1',false) \\g /dev/null
    UPDATE public.club_members SET chip_balance = 1000 WHERE user_id = '${DEE}';
    INSERT INTO public.tables(id, club_id, name, status, small_blind, big_blind, min_buy_in, max_buy_in, max_players, game_variant)
      VALUES ('${CERT_TABLE}','${CERT_CLUB}','Cert','waiting',1,2,80,200,6,'nlh');`);
  c.set(true, 6, 5000);
  c.set(true, 3, 1000, OWNER, OTHER_CLUB);
  c.set(true, 3, 1000, CERT_OWNER, CERT_CLUB);
  c.sit(ANN, 1);
  c.sit(CAT, 1, SECOND);
  c.sit(BOB, 1, OTHER_TABLE);
  c.sit(DEE, 1, CERT_TABLE);
  for (let i = 0; i < 2; i++) c.arrive();
  return c;
};
const stateOf = (c: Club, where: string) =>
  JSON.parse(c.engine(`SELECT smarter_private.club_horses_state('${where}');`));
const horsesIn = (c: Club, where: string) =>
  c
    .engine(
      `SELECT horse_id FROM smarter_private.club_horse_visits WHERE club_id = '${where}' AND status = 'open' ORDER BY opened_at;`
    )
    .split('\n')
    .filter(Boolean);
const askedToLeave = (c: Club, where: string) =>
  Number(
    c.engine(`SELECT count(*) FROM public.table_seats s JOIN smarter_private.club_horse_visits v ON v.horse_id = s.user_id AND v.status = 'open'
      JOIN public.seat_departure_requests r ON r.occupancy_id = s.occupancy_id AND r.leave_mode = 'forced'
      WHERE s.left_at IS NULL AND s.leave_pending AND v.club_id = '${where}';`)
  );
/** Whatever was owed to a bank is in that bank: what it started with, less what its own Horses lost. */
const settled = (c: Club, where: string) =>
  c.engine(`SELECT count(*) FILTER (WHERE status = 'open'), coalesce(sum(returned + late_returned - lent), 0)
    FROM smarter_private.club_horse_visits WHERE club_id = '${where}';`);
const off = statement('off', 'test: every club stops');

describe('the emergency switch', () => {
  it('one row stops every real club in its own transaction, and every chip goes to the bank that lent it', () => {
    const c = estate();
    const chips = c.chips();
    const river = horsesIn(c, CLUB);
    const creek = horsesIn(c, OTHER_CLUB);
    const cert = horsesIn(c, CERT_CLUB);
    expect([river.length, creek.length, cert.length].every((n) => n > 0)).toBe(true);
    expect(river.length).toBeGreaterThan(1);
    c.wins(ANN, river[0], 50);
    c.wins(creek[0], BOB, 70);
    c.engine(off);
    for (const [where, horses] of [
      [CLUB, river],
      [OTHER_CLUB, creek],
    ] as const) {
      expect(stateOf(c, where)).toMatchObject({
        enabled: false,
        stopped_reason: 'platform',
        refusal: 'Smarter.Poker Has Turned Horses Off For Now.',
        available: true, // he still sees his panel, and his Horses leaving
        playing: horses.length,
      });
      expect(askedToLeave(c, where)).toBe(horses.length);
    }
    // No bank pays again: not a visit, not a rebuy.
    c.wins(ANN, river[0], 150);
    expect(
      JSON.parse(
        c.engine(
          `SELECT public.fn_horse_fund_from_treasury((SELECT table_id FROM public.table_seats WHERE user_id = '${river[0]}' AND left_at IS NULL),'${river[0]}',200,'${id(401)}');`
        )
      )
    ).toMatchObject({ success: false });
    expect(
      c.refusal(`SELECT smarter_private.club_horse_lend('${CLUB}','${HORSES[15]}','${TABLE}',200);`)
    ).toContain('CLUB_HORSE_LIMIT');
    expect(c.set(true)).toMatchObject({ success: false });
    // The certificate's own club is not touched.
    expect(stateOf(c, CERT_CLUB)).toMatchObject({ enabled: true, playing: cert.length });
    expect(askedToLeave(c, CERT_CLUB)).toBe(0);

    c.sweep();
    expect(settled(c, CLUB)).toBe('0|-200.00');
    expect(settled(c, OTHER_CLUB)).toBe('0|70.00');
    expect([c.bank(), c.bank(OTHER_CLUB)]).toEqual([9800, 5070]);
    c.set(false, 3, 1000, CERT_OWNER, CERT_CLUB);
    c.sweep();
    allHome(c, chips);
  });

  it('moved back, it turns nobody on: each owner does, with his limits still there', () => {
    const c = estate();
    c.engine(off);
    c.sweep();
    c.engine(statement('on', 'test: the fault is fixed'));
    c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
    expect(c.arrive().seated.every((s: { club_id: string }) => s.club_id === CERT_CLUB)).toBe(true);
    expect(stateOf(c, CLUB)).toMatchObject({
      enabled: false,
      refusal: null,
      stopped_reason: 'platform',
      max_horses: 6,
      max_chips: 5000,
    });
    expect(c.set(true, 6, 5000)).toMatchObject({ success: true, enabled: true });
    expect(c.arrive().seated.map((s: { club_id: string }) => s.club_id)).toContain(CLUB);
  });

  it('removing the row stops everybody, the certificate too', () => {
    const c = estate();
    c.engine(`DELETE FROM smarter_private.club_horse_stage;`);
    for (const where of [CLUB, OTHER_CLUB, CERT_CLUB]) {
      expect(stateOf(c, where)).toMatchObject({ enabled: false });
      expect(askedToLeave(c, where)).toBe(horsesIn(c, where).length);
    }
  });

  it('on the platform break the switch still takes, and the Horses go when play resumes', () => {
    const c = estate();
    const chips = c.chips();
    c.engine(`UPDATE public.the_break SET frozen = true;`);
    c.engine(off);
    expect(stateOf(c, CLUB)).toMatchObject({ enabled: false, stopped_reason: 'platform' });
    c.engine(`UPDATE public.the_break SET frozen = false;`);
    for (let i = 0; i < 3; i++) c.arrive(`'{}'::uuid[]`);
    c.sweep();
    c.set(false, 3, 1000, CERT_OWNER, CERT_CLUB);
    c.sweep();
    allHome(c, chips);
  });

  it('a busy table and a busy setting hold up nobody else, and lend nothing', async () => {
    const c = estate();
    const chips = c.chips();
    const holder = spawn(`${bin}/psql`, ['-X', '-q', '-At'], { env: environment(c.db) });
    const held = new Promise((done) => holder.stdout.once('data', done));
    holder.stdin.write(
      `BEGIN; SELECT 1 FROM public.tables WHERE id = '${OTHER_TABLE}' FOR UPDATE;
       SELECT 1 FROM smarter_private.club_horse_settings WHERE club_id = '${CLUB}' FOR UPDATE;\n`
    );
    await held;
    c.engine(`BEGIN; SET LOCAL lock_timeout = '300ms'; ${off} COMMIT;`);
    // Its table was busy: the setting is off and no chair is marked yet.
    expect(stateOf(c, OTHER_CLUB)).toMatchObject({ enabled: false, stopped_reason: 'platform' });
    expect(askedToLeave(c, OTHER_CLUB)).toBe(0);
    // Its setting was busy: nothing is written, and its bank refuses all the same.
    expect(c.engine(`SELECT smarter_private.club_horses_refusal('${CLUB}');`)).toContain(
      'Turned Horses Off'
    );
    const closed = new Promise((done) => holder.on('close', done));
    holder.stdin.end('COMMIT;\n');
    await closed;
    for (let i = 0; i < 3; i++) c.arrive(`'{}'::uuid[]`);
    expect(stateOf(c, CLUB)).toMatchObject({ enabled: false, stopped_reason: 'platform' });
    c.sweep();
    c.set(false, 3, 1000, CERT_OWNER, CERT_CLUB);
    c.sweep();
    allHome(c, chips);
  });

  it('the file the emergency script writes does it, and sending it twice does nothing', () => {
    const c = estate();
    const text = migration('off', "a Horse's rebuy was paid twice");
    c.engine(text);
    c.engine(text);
    expect(stateOf(c, CLUB)).toMatchObject({ enabled: false, stopped_reason: 'platform' });
    expect(c.engine(`SELECT stage || '|' || moved_by FROM smarter_private.club_horse_stage;`)).toBe(
      "certification|a Horse's rebuy was paid twice"
    );
    expect(text).toContain(
      "-- @live-proof: (SELECT stage FROM smarter_private.club_horse_stage) = 'certification'"
    );
    expect(() => statement('off', '')).toThrow();
    expect(() => statement('sideways', 'a good reason')).toThrow();
  });
});

describe('Horses stand on the word of the person who turned them on', () => {
  /** Production's own handover door, with only its courtesy notice and its journal of roles stood in for. */
  const handOver = (c: Club, to: string) => {
    const head = /CREATE OR REPLACE FUNCTION public\.transfer_club_ownership\(/;
    const { sql } = latestMigrationMatching(head);
    const from = sql.slice(sql.search(head));
    const quote = from.match(/AS\s+(\$\w*\$)/)![1];
    const end = from.indexOf(quote, from.indexOf(quote) + quote.length) + quote.length;
    c.engine(`CREATE FUNCTION public.fn_ca_require_second_factor() RETURNS void LANGUAGE sql AS 'SELECT';
      CREATE TABLE public.role_changes(member_id uuid, old_role text, new_role text, changed_by uuid, reason text);
      ${from.slice(0, end)};`);
    c.engine(`${person(OWNER)} SELECT public.transfer_club_ownership('${CLUB}','${to}');`);
  };
  const playing = (who = OWNER) => {
    const c = club();
    c.engine(EVERY_CLUB);
    c.set(true, 3, 1000, who);
    c.sit(ANN, 1);
    const horse = c.arrive().seated[0].horse_id;
    return { c, horse };
  };

  it('a new owner: his bank lends nothing from that moment, the chips come to it, and he may turn them on himself', () => {
    const { c, horse } = playing();
    const chips = c.chips();
    c.wins(horse, ANN, 40);
    handOver(c, BOB);
    expect(c.engine(`SELECT owner_id FROM public.clubs WHERE id = '${CLUB}';`)).toBe(BOB);
    expect(c.state()).toMatchObject({
      enabled: false,
      stopped_reason: 'owner_changed',
      refusal: null,
      playing: 1,
    });
    expect(
      c.refusal(`SELECT smarter_private.club_horse_lend('${CLUB}','${HORSES[9]}','${TABLE}',200);`)
    ).toContain('CLUB_HORSE_LIMIT');
    expect(c.arrive().seated).toEqual([]);
    expect(c.leaving()).toBe(1);
    c.sweep();
    expect(c.bank()).toBe(10040);
    allHome(c, chips);
    // The old owner is an admin now, and is refused.
    expect(c.set(true, 3, 1000, OWNER)).toMatchObject({ success: false });
    c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
    expect(c.set(true, 2, 500, BOB)).toMatchObject({ success: true, enabled: true, result: 0 });
    expect(c.arrive().seated).toHaveLength(1);
  });

  it('a co-owner who turned them on and becomes the owner says so again: the bank is his now', () => {
    const { c } = playing(CO_OWNER);
    handOver(c, CO_OWNER);
    expect(c.state()).toMatchObject({ enabled: false, stopped_reason: 'owner_changed' });
    expect(c.set(true, 3, 1000, CO_OWNER)).toMatchObject({ enabled: true, playing: 1 });
    expect(c.arrive().seated).toHaveLength(1); // the first one stayed, and another came
    expect(c.leaving()).toBe(0);
  });

  for (const [how, change] of [
    ['demoted', `role = 'admin'`],
    ['made a player', `role = 'player'`],
    ['suspended', `status = 'suspended'`],
  ] as const)
    it(`a co-owner who turned them on is ${how}: they go home, and the owner decides`, () => {
      const { c, horse } = playing(CO_OWNER);
      const chips = c.chips();
      c.wins(ANN, horse, 25);
      c.engine(
        `UPDATE public.club_members SET ${change} WHERE user_id = '${CO_OWNER}' AND club_id = '${CLUB}';`
      );
      expect(c.state()).toMatchObject({ enabled: false, stopped_reason: 'staff_changed' });
      expect(c.arrive().seated).toEqual([]);
      c.sweep();
      expect(c.bank()).toBe(9975);
      allHome(c, chips);
      c.engine(`DELETE FROM public.cash_rejoin_constraints;`);
      expect(c.set(true)).toMatchObject({ enabled: true });
      expect(c.arrive().seated).toHaveLength(1);
    });

  it('once the owner has set it himself, a co-owner coming or going changes nothing', () => {
    const { c } = playing(CO_OWNER);
    c.set(true, 3, 900, OWNER);
    c.engine(`UPDATE public.club_members SET role = 'player' WHERE user_id = '${CO_OWNER}';`);
    expect(c.state()).toMatchObject({ enabled: true });
    expect(c.arrive().seated).toHaveLength(1);
  });
});

describe('the club changes under seated Horses', () => {
  const busy = () => {
    const c = club();
    c.engine(EVERY_CLUB);
    c.set(true, 6, 5000);
    c.sit(ANN, 1);
    c.sit(CAT, 1, SECOND);
    for (let i = 0; i < 3; i++) c.arrive();
    const horses = c.seated();
    expect(horses.length).toBeGreaterThan(2);
    return { c, horses };
  };

  it('closed by its owner with Horses at two tables: the bank has every chip back before it is retired', () => {
    const { c, horses } = busy();
    c.wins(ANN, horses[0], 120);
    c.leave(ANN);
    c.leave(CAT);
    const close = () => c.as(OWNER, `public.fn_close_played_club('${CLUB}','River',NULL)`);
    expect(close()).toMatchObject({ success: false });
    expect(c.leaving()).toBe(horses.length);
    c.sweep();
    c.engine(
      `SELECT set_config('app.ledger_autoskip_club_members','1',false); UPDATE public.club_members SET chip_balance = 0 WHERE club_id = '${CLUB}';`
    );
    expect(close()).toMatchObject({ success: true, chips_retired: 9880 });
    expect(c.members()).toBe(0);
    expect(c.engine(`SELECT stopped_reason FROM smarter_private.club_horse_settings;`)).toBe(
      'closing'
    );
  });

  it('suspended: nothing more is lent, every Horse goes home, and it stays off when the club is opened again', () => {
    const { c, horses } = busy();
    const chips = c.chips();
    c.engine(`UPDATE public.clubs SET status = 'suspended' WHERE id = '${CLUB}';`);
    expect(
      c.refusal(`SELECT smarter_private.club_horse_lend('${CLUB}','${HORSES[15]}','${TABLE}',200);`)
    ).toContain('CLUB_HORSE_LIMIT');
    c.arrive();
    expect(c.leaving()).toBe(horses.length);
    c.sweep();
    allHome(c, chips);
    c.engine(`UPDATE public.clubs SET status = 'active' WHERE id = '${CLUB}';`);
    expect(c.state()).toMatchObject({ enabled: false, stopped_reason: 'club', refusal: null });
  });

  it('a union application beats a new owner: the reason he reads is the one he can act on', () => {
    const { c } = busy();
    c.engine(
      `INSERT INTO public.union_applications(union_id, club_id, status) VALUES ('${UNION}','${CLUB}','pending');
       UPDATE public.clubs SET owner_id = '${STRANGER}' WHERE id = '${CLUB}';`
    );
    expect(c.state()).toMatchObject({
      enabled: false,
      stopped_reason: 'union',
      refusal: expect.stringContaining('Asked To Join A Union'),
    });
  });

  it('a club nobody gave Horses to is not offered a panel by the stage being off', () => {
    const c = club();
    expect(stateOf(c, REAL_CLUB)).toMatchObject({
      available: false,
      refusal: 'Horses Are Not Open To This Club Yet.',
    });
  });
});
