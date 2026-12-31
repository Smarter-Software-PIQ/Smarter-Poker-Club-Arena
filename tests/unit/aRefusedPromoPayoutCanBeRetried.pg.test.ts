import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/** A refusal spent the once-only key, so the retry answered already_paid and nobody was paid. */
const live = readFileSync(
  join(__dirname, '../fixtures/honest-refusals/promo-payout.live-20261231.sql'),
  'utf8'
);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [POOL, CLUB, ANN, BOB] = [1, 2, 3, 4].map(id);
const schema = `
drop schema public cascade; create schema public;
create table bbj_pools(id uuid primary key, club_id uuid, union_id uuid);
create table clubs(id uuid primary key, promo_balance numeric, updated_at timestamptz);
create table union_wallets(union_id uuid, promo_wallet numeric, updated_at timestamptz);
create table club_members(user_id uuid, club_id uuid, chip_balance numeric, updated_at timestamptz);
create table chip_transactions(club_id uuid, to_user_id uuid, amount numeric, transaction_type text, notes text);
create table financial_alerts(severity text, source text, message text, context jsonb);
create table wallet_credit_idempotency(key text primary key, user_id uuid, amount numeric);
create function fn_player_home_club(uuid, uuid) returns uuid language sql as 'select null::uuid';
create function fn_ca_declare_ledger(text, text, uuid, text, text, text[]) returns void language sql as '';
insert into bbj_pools values ('${POOL}', '${CLUB}', null);
insert into clubs values ('${CLUB}', 4, now());
insert into club_members values ('${ANN}', '${CLUB}', 0, now()), ('${BOB}', '${CLUB}', 0, now());
`;
const pay = `select fn_bbj_promo_payout_atomic('${POOL}', 10.01, array['${ANN}','${BOB}']::uuid[], 'rain', 'test');`;
const held = `select string_agg(round(chip_balance, 2)::text, '/' order by user_id) || ' float ' || (select round(promo_balance, 2) from clubs) from club_members;`;
const fund = `update clubs set promo_balance = 20;`;

let s: PromoStory;
const story = (sql: string) => s.play(`begin; ${sql} rollback;`).split('\n');
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(schema + live);
});
afterAll(() => s?.stop());

describe('a refused promo payout can be retried', () => {
  it('before: the retry said paid and nobody was', () => {
    const [refused, retried, books] = story(pay + fund + pay + held);
    expect(JSON.parse(refused).error).toBe('insufficient_promo_balance');
    expect(JSON.parse(retried)).toEqual({ success: true, already_paid: true });
    expect(books).toBe('0.00/0.00 float 20.00');
  });

  it('pays the retry once, to the cent, and never twice', () => {
    s.migrate('_a_refused_promo_payout_can_be_retried.sql');
    const [refused, retried, again, books] = story(pay + fund + pay + pay + held);
    expect(JSON.parse(refused).error).toBe('insufficient_promo_balance');
    expect(JSON.parse(retried)).toMatchObject({ success: true, amount: 10.01, recipient_count: 2 });
    expect(JSON.parse(again)).toEqual({ success: true, already_paid: true });
    expect(books).toBe('5.01/5.00 float 9.99');
  });

  it('a payout already made is never repeated when the float has since run short', () => {
    const [, again] = story(`update clubs set promo_balance = 10.01; ${pay}${pay}`);
    expect(JSON.parse(again)).toEqual({ success: true, already_paid: true });
  });

  it('leaves no key behind for an unknown pool', () => {
    const [refused, keys] = story(
      `select fn_bbj_promo_payout_atomic('${id(9)}', 1, array['${ANN}']::uuid[]); select count(*) from wallet_credit_idempotency;`
    );
    expect(JSON.parse(refused).error).toBe('pool_not_found');
    expect(keys).toBe('0');
  });
});
