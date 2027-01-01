/**
 * LAW: A CLUB'S CHIPS STAY IN THAT CLUB (Ruling 27, rule 11, 2027-01-01).
 *
 * The owner of a club outside every union may turn any Diamonds into regular chips in that club's
 * bank. That is safe only while those chips cannot leave: a club that holds chips cannot join a
 * union, and its chips cannot be seated, entered or sent anywhere else.
 *
 * Every membership of a union is a row in union_clubs: the join, the approval and the admin routes
 * of the World Hub all write it, and no browser role may. So the fence is the trigger on that row.
 * It is played here with the newest bodies in the repository on bare tables, and each place a club
 * can keep chips is tried by itself.
 *
 * KNOWN LEAKS are written with `it.fails`. They are open today. When one is closed its case turns
 * red, and `.fails` comes off.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const id = (n: number) => `'a0000000-0000-4000-8000-00000000000${n}'::uuid`;
const [OWN, UNION, MEMBER_CLUB, OTHER_CLUB] = [1, 2, 3, 4].map(id);
const [OWNER, PLAYER, STRANGER] = [5, 6, 7].map(id);
const table = { union: id(8), other: id(9), own: `'b0000000-0000-4000-8000-000000000001'::uuid` };
const event = table;

/** Production's text, then the one a later migration gives, when there is one. */
const joinBlockers = () => {
  const named = /CREATE (?:OR REPLACE )?FUNCTION public\.fn_club_union_join_blockers\(/;
  const later = migrationCorpus().some((m) => m.name > '20270101' && named.test(m.sql));
  return (
    readFileSync(join(__dirname, 'fixtures/union-fence/production-2027-01-01.sql'), 'utf8') +
    (later ? newestFunction('public.fn_club_union_join_blockers') : '')
  );
};

const TABLES = `
  create schema smarter_private; create schema auth;
  do $$ begin create role anon; create role authenticated; create role service_role; exception when duplicate_object then null; end $$;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create table profiles(id uuid primary key, is_horse boolean);
  create table unions(id uuid primary key, owner_id uuid);
  create table union_admins(union_id uuid, user_id uuid);
  create table clubs(id uuid primary key, owner_id uuid, union_id uuid, is_union boolean, is_platform boolean, asset text default 'chips',
    chip_treasury numeric default 0, promo_balance numeric default 0, insurance_balance numeric default 0);
  create table club_members(club_id uuid, user_id uuid, role text default 'player', status text default 'active', is_bot boolean,
    chip_balance numeric default 0, held_chips numeric default 0, locked_chips numeric default 0, promo_balance numeric default 0,
    joined_at timestamptz default now(), updated_at timestamptz);
  create table agents(id uuid default gen_random_uuid(), club_id uuid, user_id uuid, business_balance numeric default 0,
    player_wallet_balance numeric default 0, agent_wallet_balance numeric default 0, player_balance numeric default 0, promo_balance numeric default 0, promo_wallet_balance numeric default 0, updated_at timestamptz);
  create table tables(id uuid primary key, club_id uuid, union_id uuid, tournament_id uuid, status text);
  create table table_seats(table_id uuid, user_id uuid, club_id uuid, stack numeric, left_at timestamptz, joined_at timestamptz default now());
  create table bbj_pools(id uuid default gen_random_uuid(), club_id uuid, union_id uuid, main_balance numeric default 0, backup_balance numeric default 0,
    promo_balance numeric default 0, status text, merged_into_pool_id uuid, updated_at timestamptz);
  create table bbj_payouts(id uuid, kind text); create table bbj_unclaimed_shares(pool_id uuid, payout_id uuid, amount numeric, paid_at timestamptz);
  create table spin_bonus_pools(id uuid default gen_random_uuid(), club_id uuid unique, balance numeric default 0, seeded_amount numeric, required_seed_at_activation numeric,
    seed_source_wallet text, offered_max_stake numeric, is_active boolean, deactivated_at timestamptz, updated_at timestamptz);
  create table spin_reserve_ledger(club_id uuid, kind text, amount numeric, balance_after numeric, note text);
  create table chip_transactions(id uuid default gen_random_uuid(), club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, notes text,
    balance_after numeric, metadata jsonb, created_at timestamptz);
  create table chip_escrow(club_id uuid, user_id uuid, amount numeric, released_at timestamptz);
  create table tournament_tickets(club_id uuid, holder_id uuid, value numeric, status text default 'issued');
  create table tournaments(id uuid primary key, club_id uuid, union_id uuid, buy_in_amount numeric default 5, buy_in_fee numeric default 0, bounty_amount numeric,
    rebuy_cost numeric, addon_cost numeric, is_rebuy boolean, is_reentry boolean, add_on_available boolean, is_bounty boolean, is_pko boolean, is_mystery_bounty boolean);
  create table tournament_players(tournament_id uuid, user_id uuid, club_id uuid);
  create table union_clubs(union_id uuid, club_id uuid unique, club_commission_rate numeric);`;

/** Helpers the fence calls that are not the fence. Journals say yes, and no club has taken rake. */
const NEIGHBOURS = `
  create function smarter_private.club_rake_recorded(uuid, uuid, timestamptz, timestamptz) returns boolean language sql as 'select false';
  create function smarter_private.club_stands_alone_again(uuid) returns void language sql as 'select';
  create function fn_union_week_start(timestamptz) returns timestamptz language sql as 'select $1';
  create function fn_ca_ledger_declaration_save(text[]) returns jsonb language sql as $$select '{}'::jsonb$$;
  create function fn_ca_ledger_declaration_restore(jsonb) returns void language sql as 'select';
  create function fn_ca_declare_ledger(text, text, uuid default null, uuid default null, text default null, text[] default null) returns void language sql as 'select';
  create function fn_spin_move_owner_wallet(p_club uuid, text, text, p_amount numeric) returns numeric language sql as
    'update clubs set chip_treasury = chip_treasury + p_amount where id = p_club returning chip_treasury';
  create function fn_ca_tournament_unit_cents(uuid) returns integer language sql as 'select 1';
  create function fn_tournament_entry_split(numeric, numeric, numeric, boolean, out charge numeric) language sql as 'select $1 + $2';
  create function fn_sync_club_union_mirror() returns trigger language plpgsql as
    $$begin update clubs set union_id = new.union_id where id = new.club_id; return new; end$$;
  create function fn_caller_session_is_live() returns boolean language sql as 'select true';
  create function fn_cashier_exact_intent_begin(text, uuid, uuid, jsonb) returns jsonb language sql as $$select '{"state":"go"}'::jsonb$$;
  create function fn_cashier_exact_intent_finish(uuid, jsonb) returns jsonb language sql as 'select $2';
  create function fn_club_bank_role(p_club uuid) returns text language sql as
    'select role from club_members where club_id = p_club and user_id = auth.uid()';
  create function fn_club_cashier_can_transact(uuid, uuid, uuid) returns boolean language sql as 'select true';
  create function fn_ensure_agent_row(uuid, uuid, text) returns uuid language sql as 'select null::uuid';
  create function fn_ca_post_leg(text, text, uuid, text, uuid, numeric, uuid, text, text) returns boolean language sql as 'select true';`;

const FENCE = [
  'fn_bbj_parked_reserve',
  'fn_enforce_club_enters_union_empty',
  'fn_spin_absorb_club_pool_into_union',
  'fn_close_club_wallets_on_union_join',
  'fn_spin_pool_follows_union_membership',
  'fn_player_home_club',
  'fn_seat_club_for_user_membership_unchecked',
  'fn_seat_club_for_user',
  'fn_tournament_club_for_user',
  'fn_ca_union_wallet_that_can_pay',
  'fn_ca_cash_paying_club',
  'fn_ca_entry_paying_club',
  'fn_ca_entry_scope_ok',
  'fn_cashier_mint_scope',
  'fn_cashier_player_wallet_send',
];

/** The triggers as production has them (read 2027-01-01). */
const TRIGGERS = `
  create trigger trg_sync_agent_wallets before update on agents for each row execute function sync_agent_wallet_columns();
  create trigger trg_club_enters_a_union_empty before insert on union_clubs for each row execute function fn_enforce_club_enters_union_empty();
  create trigger trg_union_clubs_sync_mirror after insert on union_clubs for each row execute function fn_sync_club_union_mirror();
  create trigger trg_spin_pool_follows_union_membership after update of union_id on clubs for each row execute function fn_spin_pool_follows_union_membership();`;

/** The owner's club with one player in it, a union with one club, and another club on its own. */
const WORLD = `
  insert into profiles(id) values (${OWNER}), (${PLAYER}), (${STRANGER});
  insert into unions(id) values (${UNION});
  insert into clubs(id, owner_id) values (${OWN}, ${OWNER}), (${MEMBER_CLUB}, ${STRANGER}), (${OTHER_CLUB}, ${STRANGER});
  insert into union_clubs(union_id, club_id) values (${UNION}, ${MEMBER_CLUB});
  insert into club_members(club_id, user_id, role) values (${OWN}, ${OWNER}, 'owner'), (${OWN}, ${PLAYER}, 'player');
  insert into tables(id, club_id, union_id) values (${table.union}, ${MEMBER_CLUB}, ${UNION}), (${table.other}, ${OTHER_CLUB}, null), (${table.own}, ${OWN}, null);
  insert into tournaments(id, club_id, union_id) values (${event.union}, ${MEMBER_CLUB}, ${UNION}), (${event.other}, ${OTHER_CLUB}, null), (${event.own}, ${OWN}, null);
  insert into bbj_pools(club_id) values (${OWN}); insert into spin_bonus_pools(club_id) values (${OWN});
  insert into agents(club_id, user_id) values (${OWN}, ${PLAYER});`;

const JOIN = `insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN});`;

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
  s.play(
    [TABLES, NEIGHBOURS, joinBlockers(), ...FENCE.map((name) => newestFunction(`public.${name}`))]
      .concat(TRIGGERS, WORLD)
      .join('\n')
  );
}, 120_000);
afterAll(() => s?.stop());

/** One value, in a transaction that is always undone. */
const ask = (before: string, question: string) =>
  s
    .play(`begin; ${before} select 'answer=' || coalesce((${question})::text, 'nobody'); rollback;`)
    .split('\n')
    .find((line) => line.startsWith('answer='))
    ?.slice(7);

/** What a route into the union does to a club that holds ten chips in one place. */
const route = (chips: string, into = JOIN) =>
  ask(
    `${chips}
     create temp table said(m text); do $try$ begin ${into} insert into said values ('joined');
       exception when check_violation then insert into said values (sqlerrm); end $try$;`,
    'select m from said'
  );
const REFUSED = 'This club still holds chips and cannot join a union yet.';

describe('a club that holds chips cannot join a union', () => {
  it('an empty club can, so a refusal below is about the chips', () => {
    expect(route('')).toBe('joined');
  });

  it.each([
    ['its main bank', `update clubs set chip_treasury = 10 where id = ${OWN};`],
    ['its promo wallet', `update clubs set promo_balance = 10 where id = ${OWN};`],
    ["the owner's wallet", `update club_members set chip_balance = 10 where user_id = ${OWNER};`],
    ["a player's wallet", `update club_members set chip_balance = 10 where user_id = ${PLAYER};`],
    ["a player's promo", `update club_members set promo_balance = 10 where user_id = ${PLAYER};`],
    ["a player's hold", `update club_members set held_chips = 10 where user_id = ${PLAYER};`],
    ['a lock', `update club_members set locked_chips = 10 where user_id = ${PLAYER};`],
    ['an agent wallet', `update agents set agent_wallet_balance = 10;`],
    ['an agent promo', `update agents set promo_wallet_balance = 10;`],
    ['a seat', `insert into table_seats values (${table.own}, ${PLAYER}, ${OWN}, 10, null);`],
    ['its jackpot', `update bbj_pools set main_balance = 10 where club_id = ${OWN};`],
    ['its jackpot backup', `update bbj_pools set backup_balance = 10 where club_id = ${OWN};`],
  ])('ten chips in %s stop it', (_where, chips) => {
    expect(route(chips)).toBe(REFUSED);
  });

  it('the upsert the World Hub writes is the same door', () => {
    const upsert = `insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN})
      on conflict (club_id) do update set union_id = excluded.union_id;`;
    expect(route(`update clubs set chip_treasury = 10 where id = ${OWN};`, upsert)).toBe(REFUSED);
  });

  describe('KNOWN LEAKS, open on 2027-01-01', () => {
    /** Joining then pays this pool into the club's main bank, inside the union. */
    it.fails('ten chips in the Spins pool stop it', () => {
      expect(route(`update spin_bonus_pools set balance = 10 where club_id = ${OWN};`)).toBe(
        REFUSED
      );
    });
    /** A cashout that is refused or cancelled after the join goes back to the player's wallet. */
    it.fails('ten chips in a cashout that waits for an answer stop it', () => {
      expect(route(`insert into chip_escrow values (${OWN}, ${PLAYER}, 10, null);`)).toBe(REFUSED);
    });
    it.fails('an open chip ticket stops it', () => {
      expect(route(`insert into tournament_tickets values (${OWN}, ${PLAYER}, 10);`)).toBe(REFUSED);
    });
    it.fails('ten chips in the insurance bank stop it', () => {
      expect(route(`update clubs set insurance_balance = 10 where id = ${OWN};`)).toBe(REFUSED);
    });
    /** Only the service role can, and no code does. The trigger is on insert alone. */
    it.fails('a union row changed to name this club is refused', () => {
      const change = `update union_clubs set club_id = ${OWN} where club_id = ${MEMBER_CLUB};`;
      expect(route(`update clubs set chip_treasury = 10 where id = ${OWN};`, change)).toBe(REFUSED);
    });
    /** Only the service role can. The World Hub writes it after the union row was accepted. */
    it.fails('the union written on the club itself is refused', () => {
      const write = `update clubs set union_id = ${UNION} where id = ${OWN};`;
      expect(route(`update clubs set chip_treasury = 10 where id = ${OWN};`, write)).toBe(REFUSED);
    });
  });
});

describe("a club's chips are spent in that club only", () => {
  const RICH = `update club_members set chip_balance = 100 where user_id in (${OWNER}, ${PLAYER});`;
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
          expect(ask(world, question), question).not.toBe(own);
      }
  });

  it("the same player's own table and event do charge it", () => {
    const t = `${PLAYER}, ${table.own}, null`;
    expect(ask(RICH, `select fn_seat_club_for_user(${t})`)).toBe(own);
    expect(ask(RICH, `select fn_tournament_club_for_user(${t})`)).toBe(own);
  });

  it('an event elsewhere takes no entry from somebody who belongs only here', () => {
    const me = `${RICH} select set_config('test.uid', ${PLAYER}::text, true);`;
    for (const [club, answer] of [
      [MEMBER_CLUB, 'false'],
      [UNION, 'false'],
      [OTHER_CLUB, 'false'],
      [OWN, 'true'],
    ])
      expect(ask(me, `select fn_ca_entry_scope_ok(${PLAYER}, ${club})`)).toBe(answer);
  });

  it('a wallet send reaches members of this club only', () => {
    const me = `${RICH} select set_config('test.uid', ${OWNER}::text, true);`;
    const send = (to: string, club = OWN) =>
      ask(
        me,
        `select coalesce(r->>'error', r->>'success') from fn_cashier_player_wallet_send(${club}, ${to}, 5, 'player_wallet', 'x', gen_random_uuid()) r`
      );
    expect(send(PLAYER)).toBe('true');
    expect(send(STRANGER)).toBe('Recipient Is Not An Active Member Of This Club');
    expect(send(PLAYER, MEMBER_CLUB)).toBe('Your Cashier Authority Is No Longer Active');
  });

  it('the owner mints here, and nobody mints into a club of a union', () => {
    const as = (who: string) => `select set_config('test.uid', ${who}::text, true);`;
    expect(ask(as(OWNER), `select fn_cashier_mint_scope(${OWN})`)).toBe('club');
    expect(ask(as(PLAYER), `select fn_cashier_mint_scope(${OWN})`)).toBe('nobody');
    expect(ask(as(STRANGER), `select fn_cashier_mint_scope(${MEMBER_CLUB})`)).toBe('nobody');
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
