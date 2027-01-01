/**
 * LAW: A CLUB'S CHIPS STAY IN THAT CLUB (Ruling 27, rule 11, 2027-01-01).
 *
 * The owner of a club outside every union may turn any Diamonds into regular chips in that club's
 * bank. That is safe only while those chips cannot leave: a club that holds chips cannot join a
 * union, and its chips cannot be seated, entered or sent anywhere else.
 *
 * Every membership of a union is a row in union_clubs: the join, the approval and the admin routes
 * of the World Hub all write it, and no browser role may. So the fence is the trigger on that row.
 * It is played here on bare tables with the functions as they run, and each place a club
 * can keep chips is tried by itself.
 * Six ways round it were open on 2027-01-01. They are played first as production was, where each
 * goes through, and then as it is, where none does.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';
import {
  ask,
  event,
  given,
  JOIN,
  MEMBER_CLUB,
  OTHER_CLUB,
  OWN,
  OWNER,
  PLAYER,
  productionBodies,
  REFUSED,
  route as into,
  STRANGER,
  table,
  UNION,
  unionFence,
} from './helpers/unionFence';

/** What the club holds is there before the case begins. */
const route = (s: PromoStory, chips: string, door?: string) => into(s, given(chips), door);

let then: PromoStory;
let s: PromoStory;
beforeAll(() => {
  then = unionFence('on 2027-01-01');
  s = unionFence('today');
}, 180_000);
afterAll(() => {
  then?.stop();
  s?.stop();
});

it("the bodies played as 'then' are the ones production ran", () => {
  const md5 = Object.fromEntries(productionBodies().map((f) => [f.name, f.md5]));
  expect(md5).toMatchObject({
    fn_club_union_join_blockers: '1231e7223d37d07fa5f50d4501418acc',
    fn_enforce_club_enters_union_empty: 'e9364155aefe5105d8e2ac9bcfecdd9b',
    fn_spin_deactivate: 'f11a7e277a92cc6d68706818a080845b',
    fn_spin_move_owner_wallet: '1cbfcf55f0abf1475f76d2861b96b71e',
    fn_ca_autoledger: 'ceb53c916648f025bdae6fe0e03e5e8b',
    fn_ca_funded_chip_return_journal: '3b6f634ccd6214c9d31300789606b5cd',
    fn_spin_expire_unfilled: '6f7ec84ad4c5b1f2734ceb2e6b457743',
  });
});

describe('a club that holds chips cannot join a union', () => {
  it('an empty club can, so a refusal below is about the chips', () => {
    expect(route(s, '')).toBe('joined');
  });

  it.each([
    ['its main bank', `update clubs set chip_treasury = 10 where id = ${OWN};`],
    ['its promo wallet', `update clubs set promo_balance = 10 where id = ${OWN};`],
    ["the owner's wallet", `update club_members set chip_balance = 10 where user_id = ${OWNER};`],
    ["a player's wallet", `update club_members set chip_balance = 10 where user_id = ${PLAYER};`],
    ["a player's promo", `update club_members set promo_balance = 10 where user_id = ${PLAYER};`],
    ["a player's hold", `update club_members set held_chips = 10 where user_id = ${PLAYER};`],
    ['a lock', `update club_members set locked_chips = 10 where user_id = ${PLAYER};`],
    ['an agent wallet', `update agents set agent_wallet_balance = 10, business_balance = 10;`],
    ['an agent promo', `update agents set promo_wallet_balance = 10, promo_balance = 10;`],
    ['a seat', `insert into table_seats values (${table.own}, ${PLAYER}, ${OWN}, 10, null);`],
    ['its jackpot', `update bbj_pools set main_balance = 10 where club_id = ${OWN};`],
    ['its jackpot backup', `update bbj_pools set backup_balance = 10 where club_id = ${OWN};`],
  ])('ten chips in %s stop it', (_where, chips) => {
    expect(route(s, chips)).toBe(REFUSED);
  });

  /** Each place or way that was open, and the chips it was open to. */
  const BANK = `update clubs set chip_treasury = 10 where id = ${OWN};`;
  const WAS_OPEN: Array<[string, string, string?]> = [
    /* Joining then paid this pool into the club's main bank, inside the union. */
    ['the Spins pool', `update spin_bonus_pools set balance = 10 where club_id = ${OWN};`],
    /* Refused after the join, it went back to the player's wallet. */
    [
      'a cashout that waits for an answer',
      `insert into cashout_requests(id, club_id) values (${STRANGER}, ${OWN});
       insert into chip_escrow values (${STRANGER}, ${PLAYER}, 10, null);`,
    ],
    ['an open chip ticket', `insert into tournament_tickets values (${OWN}, ${PLAYER}, 10);`],
    ['the insurance bank', `update clubs set insurance_balance = 10 where id = ${OWN};`],
    [
      'the main bank, by changing a union row to name this club',
      BANK,
      `update union_clubs set club_id = ${OWN} where club_id = ${MEMBER_CLUB};`,
    ],
  ];
  it.each(WAS_OPEN)('ten chips in %s went through, and are stopped', (_where, chips, door) => {
    expect(route(then, chips, door)).toBe('joined');
    expect(route(s, chips, door)).toBe(REFUSED);
  });

  it('the club record named a union by itself, and now follows a membership', () => {
    const write = `update clubs set union_id = ${UNION} where id = ${OWN};`;
    expect(route(then, BANK, write)).toBe('joined');
    expect(route(s, BANK, write)).toBe('This Club Is Not A Member Of That Union.');
    expect(route(s, '', write)).toBe('This Club Is Not A Member Of That Union.');
    const born = `insert into clubs(id, union_id) values (gen_random_uuid(), ${UNION});`;
    expect(route(s, '', born)).toBe('This Club Is Not A Member Of That Union.');
  });

  it('prize money an event still owes, and a hand that is still settling, stop it', () => {
    const owed = `insert into tournament_escrow(tournament_id, prize_balance) values (${event.own}, 10);`;
    const seed = `insert into club_opening_setups values (${OWN}, 10);`;
    for (const chips of [
      owed,
      seed,
      `insert into cash_rake_pending(table_id, amount) values (${table.own}, 1);`,
      `insert into hand_bank_obligation_pending(table_id, felt_amount) values (${table.own}, 0);`,
      `insert into hand_wallet_return_pending(club_id) values (${OWN});`,
    ]) {
      expect(route(then, chips), chips).toBe('joined');
      expect(route(s, chips), chips).toBe(REFUSED);
    }
  });

  it('an empty club joins with its waiting games: they are cancelled, all of them', () => {
    const games = (kind: string) =>
      `insert into tournaments(id, club_id, tournament_type, status) select gen_random_uuid(), ${OWN}, '${kind}', 'REGISTERING' from generate_series(1, 3);`;
    const waiting = games('SPIN') + games('SNG');
    // The second cancellation was refused inside the first one's lane.
    expect(route(then, waiting)).toMatch(/^A club tournament could not be removed/);
    expect(route(s, waiting)).toBe('joined');
    expect(
      ask(
        s,
        given(waiting) + JOIN,
        `select count(*) from tournaments where club_id = ${OWN} and status <> 'CANCELLED'`
      )
    ).toBe('0');
  });

  it('an add on that waits for the next hand stops it, and one that has landed does not', () => {
    const addon = (landed: string) =>
      `insert into table_pending_addons(table_id, user_id, amount, resolved_at) values (${table.own}, ${PLAYER}, 10, ${landed});`;
    expect(route(then, addon('null'))).toBe('joined');
    expect(route(s, addon('null'))).toBe(REFUSED);
    expect(route(s, addon('now()'))).toBe('joined');
    expect(
      JSON.parse(
        ask(s, given(addon('null')), `select fn_club_union_join_blockers(${OWN})->'steps'`) ?? ''
      )
    ).toEqual([
      '10.00 Chips Are Add Ons Waiting For The Next Hand. They Go Back To The Player When The Table Closes.',
    ]);
  });

  it('insurance in an old club wallet is called insurance', () => {
    const old = given(`insert into club_wallets(club_id, insurance_balance) values (${OWN}, 10);`);
    expect(ask(s, old, `select fn_club_union_join_blockers(${OWN})->'steps'->>0`)).toBe(
      "10.00 Chips Are The Club's Own: Bank 0.00, Promo 0.00, Jackpot 0.00, Insurance 10.00. Last, Empty The Club Bank In Club Settings."
    );
  });

  it('the stores nobody fills are counted too', () => {
    for (const chips of [
      `update clubs set chip_pool = 10 where id = ${OWN};`,
      `insert into club_wallets(club_id, chip_balance) values (${OWN}, 10);`,
      `insert into club_wallets(club_id, insurance_balance) values (${OWN}, 10);`,
      `insert into chip_escrow_holds values (${OWN}, ${PLAYER}, 10, 'held');`,
    ])
      expect(route(s, chips), chips).toBe(REFUSED);
  });

  it('what is over does not count: an answered cashout, a used ticket, and what a Horse holds', () => {
    const over = `
      insert into cashout_requests(id, club_id) values (${STRANGER}, ${OWN});
      insert into chip_escrow values (${STRANGER}, ${PLAYER}, 10, now());
      insert into tournament_tickets values (${OWN}, ${PLAYER}, 10, 'redeemed');
      update profiles set is_horse = true where id = ${STRANGER};
      insert into club_members(club_id, user_id, chip_balance) values (${OWN}, ${STRANGER}, 50);
      insert into tournament_tickets values (${OWN}, ${STRANGER}, 10);`;
    expect(route(s, over)).toBe('joined');
  });

  it('the check also answers the week question, so a route can ask both before it closes a table', () => {
    const rake = (yes: boolean) =>
      `create or replace function smarter_private.club_rake_recorded(uuid, uuid, timestamptz, timestamptz) returns boolean language sql as 'select ${yes}';`;
    const asked = `select fn_club_union_join_blockers(${OWN})->>'rake_this_week'`;
    expect(ask(s, rake(false), asked)).toBe('false');
    expect(ask(s, rake(true), asked)).toBe('true');
    expect(route(s, '', `${rake(true)} ${JOIN}`)).toMatch(/taken rake/);
  });

  it('the refusal says what to empty and how, players first and the bank last', () => {
    const chips = `
      update clubs set chip_treasury = 99700 where id = ${OWN};
      update bbj_pools set main_balance = 100 where club_id = ${OWN};
      update spin_bonus_pools set balance = 198.8 where club_id = ${OWN};
      update club_members set chip_balance = 12.5 where user_id = ${PLAYER};`;
    expect(
      JSON.parse(ask(s, given(chips), `select fn_club_union_join_blockers(${OWN})->'steps'`) ?? '')
    ).toEqual([
      '12.50 Chips Are In Player Wallets, Yours Included. Claim Them Back To The Club Bank.',
      '198.80 Chips Are In The Spins Wallet. Turn Spins Off When No Spin Is Running.',
      "99,800.00 Chips Are The Club's Own: Bank 99,700.00, Promo 0.00, Jackpot 100.00, Insurance 0.00. Last, Empty The Club Bank In Club Settings.",
    ]);
  });
});

describe('a club already in a union is left alone', () => {
  const RICH = `update clubs set chip_treasury = 5000 where id = ${MEMBER_CLUB}; update spin_bonus_pools set balance = 9;`;
  const pair = `${UNION}, ${MEMBER_CLUB}`;

  it('its rate changes, and the same pair written again passes, while it holds chips', () => {
    for (const write of [
      `update union_clubs set club_commission_rate = 0.8 where club_id = ${MEMBER_CLUB};`,
      `insert into union_clubs(union_id, club_id) values (${pair}) on conflict (union_id, club_id) do update set union_id = excluded.union_id, club_id = excluded.club_id;`,
      `update clubs set union_id = ${UNION}, club_commission_rate = 0.8 where id = ${MEMBER_CLUB};`,
    ])
      expect(route(s, RICH, write), write).toBe('joined');
  });

  it('the membership it is let in by is held until the write commits', () => {
    expect(newestFunction('public.fn_enforce_club_enters_union_empty')).toMatch(
      /FROM public\.union_clubs uc\s+WHERE [^;]* FOR SHARE;\s+IF FOUND THEN\s+RETURN NEW;/
    );
  });

  it('it can leave, and the World Hub order works both ways', () => {
    const leave = `delete from union_clubs where club_id = ${MEMBER_CLUB}; update clubs set union_id = null where id = ${MEMBER_CLUB};`;
    expect(route(s, RICH, leave)).toBe('joined');
    const join = `${JOIN} update clubs set union_id = ${UNION}, club_commission_rate = 0.9 where id = ${OWN};`;
    expect(ask(s, join, `select union_id from clubs where id = ${OWN}`)).toBe(UNION.slice(1, 37));
  });
});

describe("a club's chips are spent in that club only", () => {
  const RICH = given(
    `update club_members set chip_balance = 100 where user_id in (${OWNER}, ${PLAYER});`
  );
  /** The same player also belongs to both other clubs, with nothing there. */
  const EVERYWHERE = `insert into club_members(club_id, user_id) values (${MEMBER_CLUB}, ${PLAYER}), (${OTHER_CLUB}, ${PLAYER});`;
  const own = OWN.slice(1, 37);

  it.each([
    ['a member of no other club', RICH],
    ['a member of every club', RICH + EVERYWHERE],
  ])('no table or event elsewhere charges this club: %s', (_who, world) => {
    for (const where of ['union', 'other'] as const)
      for (const asked of ['null', OWN]) {
        const t = `${PLAYER}, ${table[where]}`;
        for (const question of [
          `select fn_seat_club_for_user(${t}, ${asked})`,
          `select fn_ca_cash_paying_club(${t}, ${asked}, 5)`,
          `select fn_tournament_club_for_user(${t}, ${asked})`,
          `select fn_ca_entry_paying_club(${t})`,
        ])
          expect(ask(s, world, question), question).not.toBe(own);
      }
  });

  it("the same player's own table and event do charge it", () => {
    const t = `${PLAYER}, ${table.own}, null`;
    expect(ask(s, RICH, `select fn_seat_club_for_user(${t})`)).toBe(own);
    expect(ask(s, RICH, `select fn_tournament_club_for_user(${t})`)).toBe(own);
  });

  it('an event elsewhere takes no entry from somebody who belongs only here', () => {
    const me = `${RICH} select set_config('test.uid', ${PLAYER}::text, true);`;
    for (const [club, answer] of [
      [MEMBER_CLUB, 'false'],
      [UNION, 'false'],
      [OTHER_CLUB, 'false'],
      [OWN, 'true'],
    ])
      expect(ask(s, me, `select fn_ca_entry_scope_ok(${PLAYER}, ${club})`)).toBe(answer);
  });

  it('a wallet send reaches members of this club only', () => {
    const me = `${RICH} select set_config('test.uid', ${OWNER}::text, true);`;
    const send = (to: string, club = OWN) =>
      ask(
        s,
        me,
        `select coalesce(r->>'error', r->>'success') from fn_cashier_player_wallet_send(${club}, ${to}, 5, 'player_wallet', 'x', gen_random_uuid()) r`
      );
    expect(send(PLAYER)).toBe('true');
    expect(send(STRANGER)).toBe('Recipient Is Not An Active Member Of This Club');
    expect(send(PLAYER, MEMBER_CLUB)).toBe('Your Cashier Authority Is No Longer Active');
  });

  it('the owner mints here, and nobody mints into a club of a union', () => {
    const as = (who: string) => `select set_config('test.uid', ${who}::text, true);`;
    expect(ask(s, as(OWNER), `select fn_cashier_mint_scope(${OWN})`)).toBe('club');
    expect(ask(s, as(PLAYER), `select fn_cashier_mint_scope(${OWN})`)).toBe('nobody');
    expect(ask(s, as(STRANGER), `select fn_cashier_mint_scope(${MEMBER_CLUB})`)).toBe('nobody');
  });
});

describe('every door asks the function above it', () => {
  it('a club with players entered in an event is refused before its entries are paid back', () => {
    expect(newestFunction('public.fn_ca_union_join_removes_club_games')).toMatch(
      /FROM public\.tournament_players p WHERE p\.tournament_id = t\.id\)\);\s+IF v_blocking > 0 THEN\s+RAISE EXCEPTION/
    );
  });

  it.each([
    ['atomic_table_buyin', 'fn_ca_cash_paying_club'],
    ['fn_ca_cash_paying_club', 'fn_seat_club_for_user'],
    ['fn_ca_entry_paying_club', 'fn_tournament_club_for_user'],
    ['fn_mint_chips_from_diamonds', 'fn_cashier_mint_scope'],
  ])('%s asks %s', (door, asks) => {
    expect(newestFunction(`public.${door}`).replace(/--.*$/gm, '')).toContain(`${asks}(`);
  });
});
