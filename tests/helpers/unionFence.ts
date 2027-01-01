/**
 * A bare database with the fence of Ruling 27, rule 11: what a club met on 2027-01-01, and what it
 * meets with the migrations of this repository. Everything about money is production's own text.
 * Used by the two laws that hold it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newestFunction } from './promoRulesToday';
import { PromoStory } from './promoStory';

export const id = (n: number) => `'a0000000-0000-4000-8000-00000000000${n}'::uuid`;
export const [OWN, UNION, MEMBER_CLUB, OTHER_CLUB] = [1, 2, 3, 4].map(id);
export const [OWNER, PLAYER, STRANGER] = [5, 6, 7].map(id);
export const table = {
  union: id(8),
  other: id(9),
  own: `'b0000000-0000-4000-8000-000000000001'::uuid`,
};
export const event = table;

const TABLES = `
  create schema smarter_private; create schema auth;
  do $$ begin create role anon; create role authenticated; create role service_role; exception when duplicate_object then null; end $$;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create table profiles(id uuid primary key, is_horse boolean, username text, full_name text);
  create table unions(id uuid primary key, owner_id uuid);
  create table union_admins(union_id uuid, user_id uuid);
  create table clubs(id uuid primary key, owner_id uuid, union_id uuid, is_union boolean, is_platform boolean, asset text default 'chips', name text default 'Own Club', lifecycle_status text default 'active', spins_enabled boolean, spins_preseed_amount numeric,
    club_commission_rate numeric, updated_at timestamptz, chip_pool numeric default 0,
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
  create table spin_bonus_pools(id uuid default gen_random_uuid(), club_id uuid not null unique, owner_kind text, balance numeric default 0, seeded_amount numeric default 0,
    required_seed_at_activation numeric default 0, seed_source_wallet text, offered_max_stake numeric default 0, is_active boolean default false, deactivated_at timestamptz,
    seed_returned_amount numeric default 0, seed_returned_at timestamptz, surplus_returned numeric default 0, updated_at timestamptz);
  create table spin_reserve_ledger(club_id uuid, kind text, amount numeric, balance_after numeric, note text);
  create table chip_transactions(id uuid default gen_random_uuid(), club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, notes text,
    balance_after numeric, metadata jsonb, created_at timestamptz);
  create table cashout_requests(id uuid primary key default gen_random_uuid(), club_id uuid, player_id uuid);
  create table chip_escrow(cashout_request_id uuid, player_id uuid, amount numeric, released_at timestamptz);
  create table chip_escrow_holds(club_id uuid, user_id uuid, amount numeric, status text);
  create table club_wallets(club_id uuid, chip_balance numeric);
  create table tournament_tickets(club_id uuid, holder_id uuid, value numeric, status text default 'issued');
  create table tournaments(id uuid primary key, club_id uuid, union_id uuid, buy_in_amount numeric default 5, buy_in_fee numeric default 0, tournament_type text, status text, bounty_amount numeric,
    rebuy_cost numeric, addon_cost numeric, is_rebuy boolean, is_reentry boolean, add_on_available boolean, is_bounty boolean, is_pko boolean, is_mystery_bounty boolean);
  create table tournament_players(tournament_id uuid, user_id uuid, club_id uuid);
  create table union_clubs(union_id uuid, club_id uuid, club_commission_rate numeric, unique (union_id, club_id));
  create table union_wallets(union_id uuid primary key, chip_balance numeric default 0, updated_at timestamptz);
  create table union_wallet_transactions(union_id uuid, wallet text, direction text, amount numeric, balance_after numeric, tx_type text, notes text);
  create table ca_money_rpc_registry(proname text primary key, status text, notes text);
  create table ca_mint_ledger(op_id text, action text, asset text, holder_type text, holder_id uuid, holder_label text, amount numeric, balance_before numeric,
    balance_after numeric, supply_after numeric, reason text, performed_by uuid, performed_by_label text, chip_ledger_id uuid);
  create table chip_ledger(id uuid default gen_random_uuid(), created_at timestamptz default clock_timestamp(), performed_by uuid, from_type text constraint chip_ledger_from_type_check check (from_type in ('player_wallet','club_treasury','agent_wallet','promo_wallet','club_wallet','union_bank','bbj_pool','spin_reserve','insurance_bank','chip_retirement','settlement_suspense')), from_entity_id uuid, from_label text,
    to_type text, to_entity_id uuid, to_label text, amount numeric,
    category text constraint chip_ledger_category_check check (category in ('rake','overlay','burn','transfer','reversal','treasury_transfer','adjustment')), club_id uuid, union_id uuid, table_id uuid, tournament_id uuid, hand_id uuid, settlement_id uuid,
    description text, idempotency_key text, correlation_id text, status text default 'posted', epoch_id integer, pre_from_balance numeric, post_from_balance numeric,
    pre_to_balance numeric, post_to_balance numeric, metadata jsonb);`;

const NEIGHBOURS = `
  create function smarter_private.club_rake_recorded(uuid, uuid, timestamptz, timestamptz) returns boolean language sql as 'select false';
  create function smarter_private.club_stands_alone_again(uuid) returns void language sql as 'select';
  create function fn_union_week_start(timestamptz) returns timestamptz language sql as 'select $1';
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
  create function fn_ca_post_leg(text, text, uuid, text, uuid, numeric, uuid, text, text) returns boolean language sql as 'select true';
  create function fn_ca_require_second_factor() returns void language sql as 'select';
  create function fn_platform_frozen() returns boolean language sql as 'select false';
  create function fn_ca_lock_settlement_lane_for_club(uuid) returns void language sql as 'select';
  create function smarter_private.played_club_close_reason(p_club uuid) returns text language sql as $$select 'Somebody Still Holds Chips Here.'
    where exists (select 1 from club_members where club_id = p_club and chip_balance + held_chips <> 0)$$;`;

/** Functions this change does not touch, as the newest migration gives them. */
const FENCE = [
  'fn_bbj_parked_reserve',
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

const FIXTURE = join(__dirname, '../fixtures/union-fence/production-2027-01-01.sql');
/** Production's own text on that day: the body a migration pins is the body played here. */
export const productionBodies = () =>
  readFileSync(FIXTURE, 'utf8')
    .split(/(?=^CREATE OR REPLACE FUNCTION )/m)
    .slice(1)
    .map((body) => ({
      name: /FUNCTION public\.(\w+)\(/.exec(body)![1],
      body,
      md5: createHash('md5')
        .update(body.trimEnd().replace(/\n?;$/, '') + '\n')
        .digest('hex'),
    }));

/** The triggers as production had them (read 2027-01-01). */
const TRIGGERS = `
  -- The one part of the journal's own row step this needs: the key a caller declared.
  create function journal_key() returns trigger language plpgsql as
    $$begin new.idempotency_key := coalesce(new.idempotency_key, nullif(current_setting('app.ledger_idempotency_key', true), '')); return new; end$$;
  create trigger journal_key before insert on chip_ledger for each row execute function journal_key();
  create trigger trg_sync_agent_wallets before update on agents for each row execute function sync_agent_wallet_columns();
  create trigger trg_club_enters_a_union_empty before insert on union_clubs for each row execute function fn_enforce_club_enters_union_empty();
  create trigger trg_union_clubs_sync_mirror after insert on union_clubs for each row execute function fn_sync_club_union_mirror();
  create trigger trg_spin_pool_follows_union_membership after update of union_id on clubs for each row execute function fn_spin_pool_follows_union_membership();
  create trigger trg_ca_autoledger after update of chip_treasury, promo_balance, insurance_balance on clubs for each row
    execute function fn_ca_autoledger('chip_treasury=club_treasury', 'promo_balance=promo_wallet', 'insurance_balance=insurance_bank');
  create trigger trg_ca_autoledger after update of main_balance, backup_balance, promo_balance on bbj_pools for each row
    execute function fn_ca_autoledger('main_balance=bbj_pool', 'backup_balance=bbj_pool', 'promo_balance=bbj_pool');
  create trigger trg_ca_autoledger after update of balance on spin_bonus_pools for each row execute function fn_ca_autoledger('balance=spin_reserve');`;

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

const MIGRATIONS = [
  '_a_club_joins_a_union_with_nothing_left.sql',
  '_turning_spins_off_returns_the_whole_pool.sql',
  '_an_owner_empties_the_club_bank_before_a_union.sql',
];
/** What a later migration could rewrite: it is played last, so dropping the fence fails here. */
const NEWEST = [
  'fn_club_union_join_blockers',
  'fn_enforce_club_enters_union_empty',
  'fn_club_union_needs_its_membership',
  'fn_spin_deactivate',
  'fn_club_bank_emptying_state',
  'fn_club_empties_its_bank',
];

/** A server with the world in it, as it was, or with today's migrations. */
export function unionFence(when: 'on 2027-01-01' | 'today'): PromoStory {
  const s = PromoStory.empty();
  try {
    s.play(
      [TABLES, NEIGHBOURS, ...productionBodies().map((f) => f.body)]
        .concat(
          FENCE.map((name) => newestFunction(`public.${name}`)),
          TRIGGERS,
          WORLD
        )
        .join('\n')
    );
    if (when === 'today') {
      for (const file of MIGRATIONS) s.migrate(file);
      s.play(NEWEST.map((name) => newestFunction(`public.${name}`)).join('\n'));
    }
    return s;
  } catch (error) {
    s.stop();
    throw error;
  }
}

/** One value, in a transaction that is always undone. */
export const ask = (s: PromoStory, before: string, question: string) =>
  s
    .play(`begin; ${before} select 'answer=' || coalesce((${question})::text, 'nobody'); rollback;`)
    .split('\n')
    .find((line) => line.startsWith('answer='))
    ?.slice(7);

export const JOIN = `insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN})
  on conflict (union_id, club_id) do update set club_commission_rate = excluded.club_commission_rate;`;
export const REFUSED = 'This Club Still Holds Chips And Cannot Join A Union Yet.';

/** What a route into the union does to the club, and `joined` when nothing stops it. */
export const route = (s: PromoStory, chips: string, into = JOIN) =>
  ask(
    s,
    `${chips}
     create temp table said(m text); do $try$ begin ${into} insert into said values ('joined');
       exception when check_violation then insert into said values (sqlerrm); end $try$;`,
    'select m from said'
  );
