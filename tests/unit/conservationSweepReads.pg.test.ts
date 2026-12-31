import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * THE CONSERVATION SWEEP READS ONLY WHAT CAN HAVE MOVED (2026-12-30).
 * The production checkpoint, which probes every pool, is the oracle: after each
 * step both versions must keep exactly the same rows.
 */
const before = readFileSync(
  join(__dirname, '../fixtures/conservation-sweep/checkpoint-advance.live-20261230.sql'),
  'utf8'
);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const schema = `
drop schema public cascade; create schema public;
create table clubs(id uuid primary key, is_union boolean, union_id uuid);
create table tables(id int, club_id uuid, union_id uuid, is_private boolean, is_deleted boolean, status text);
create table tournaments(id int, club_id uuid, union_id uuid, is_private boolean, status text);
create table ca_chip_baseline(taken_at timestamptz);
create table bbj_pools(id uuid primary key, created_at timestamptz);
create table ca_bbj_pool_snapshots(pool_id uuid, taken_at timestamptz, is_baseline boolean);
create table chip_ledger(club_id uuid, category text, amount numeric, from_type text, to_type text, from_entity_id uuid, to_entity_id uuid, created_at timestamptz);
create table ca_ledger_audit_marks(metric text primary key, from_at timestamptz, through_at timestamptz, to_total numeric default 0, from_total numeric default 0, legs bigint, advanced_at timestamptz);
create table ca_ledger_audit_member_net(club_id uuid, user_id uuid, net numeric, primary key(club_id, user_id));
create table ca_ledger_audit_bbj_pool(pool_id uuid primary key, seeded numeric, burned numeric, absorbed numeric, absorbed_to timestamptz);
insert into bbj_pools select ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid, now() - interval '40 days' + n * interval '1 day' from generate_series(1,9) n;
insert into ca_bbj_pool_snapshots select id, created_at, true from bbj_pools where id < '${id(8)}';
`;
let s: PromoStory;
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(schema + before);
  s.play(
    'create function fn_union_house_club_stamp_check() returns bigint language sql as $$select 0::bigint$$'
  );
  s.play('alter function fn_ca_ledger_audit_checkpoint_advance() rename to advance_before');
  s.play(before);
  s.migrate('_the_conservation_sweep_reads_only_what_can_have_moved.sql');
  s.migrate('_the_conservation_sweep_picks_its_pools_first.sql');
});
afterAll(() => s?.stop());

const kept =
  "select coalesce(jsonb_agg(to_jsonb(k) order by k.pool_id), '[]') from ca_ledger_audit_bbj_pool k; select to_total||'/'||from_total||'/'||legs from ca_ledger_audit_marks where metric = 'bbj_epoch';";
/** Both versions from the same state in the same transaction clock; the old one is undone. */
const step = () => {
  const rows = s
    .play(
      `begin; savepoint a; select 1 from advance_before(); ${kept} rollback to a;
       select 1 from fn_ca_ledger_audit_checkpoint_advance(); ${kept} commit;`
    )
    .split('\n');
  expect(rows).toHaveLength(6);
  expect(rows.slice(4)).toEqual(rows.slice(1, 3));
  return JSON.parse(rows[4]) as {
    pool_id: string;
    seeded: number;
    burned: number;
    absorbed: number | null;
  }[];
};
const leg = (cat: string, amount: number, from: number | null, to: number | null, ago: string) =>
  s.play(`insert into chip_ledger(category, amount, from_type, from_entity_id, to_type, to_entity_id, created_at) values
    ('${cat}', ${amount}, ${from ? `'bbj_pool','${id(from)}'` : "'club',null"}, ${to ? `'bbj_pool','${id(to)}'` : "'club',null"}, now() - interval '${ago}')`);

describe('the conservation sweep reads only what can have moved', () => {
  it('keeps the same rows as reading every pool, step by step', () => {
    leg('seed', 100, null, 2, '38 days');
    leg('seed', 100, null, 3, '36 days');
    leg('burn', 40, 3, null, '30 days');
    leg('bbj_contribution', 7, null, 4, '20 days');
    expect(step()).toHaveLength(8); // every pool opened after the first

    // Nothing moved; then one pool moves; then a leg between two pools.
    s.play("update ca_ledger_audit_marks set through_at = now() - interval '5 days'");
    step();
    s.play("update ca_ledger_audit_marks set through_at = now() - interval '3 days'");
    leg('seed', 5, null, 5, '2 days');
    expect(step().find((r) => r.pool_id === id(5))!.seeded).toBe(5);
    s.play("update ca_ledger_audit_marks set through_at = now() - interval '1 day'");
    leg('transfer', 3, 6, 7, '20 hours');
    const both = step();
    expect(both.find((r) => r.pool_id === id(6))!.burned).toBe(3);
    expect(both.find((r) => r.pool_id === id(7))!.seeded).toBe(3);
  });

  it('still reads a pool that is new, or whose opening moved, or only now settled', () => {
    s.play(`insert into bbj_pools values ('${id(20)}', now() - interval '9 hours')`);
    expect(step().some((r) => r.pool_id === id(20))).toBe(true);
    s.play(
      `insert into ca_bbj_pool_snapshots values ('${id(8)}', now() - interval '10 days', true)`
    );
    expect(step().find((r) => r.pool_id === id(8))!.absorbed).toBe(0);
    s.play(
      `update ca_bbj_pool_snapshots set taken_at = now() - interval '35 days' where pool_id = '${id(3)}'`
    );
    expect(step().find((r) => r.pool_id === id(3))!.absorbed).toBe(100);
  });

  it('reads the journal for the pools that changed, not for every pool ever opened', () => {
    s.play(`create index led_to on chip_ledger(to_entity_id, created_at);
      create index led_from on chip_ledger(from_entity_id, created_at);
      insert into bbj_pools select ('00000000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid, now() - interval '20 days' from generate_series(1,3000) n;
      create index base on ca_bbj_pool_snapshots(pool_id, taken_at) where is_baseline;
      insert into ca_bbj_pool_snapshots select p.id, p.created_at, true from bbj_pools p where p.id > '00000000-0000-0000-0001-000000000000';
      insert into chip_ledger(category, amount, from_type, from_entity_id, to_type, created_at)
        select 'bbj_payout', 1, 'bbj_pool', p.id, 'club', now() - interval '15 days' from bbj_pools p, generate_series(1,4) where p.id > '00000000-0000-0000-0001-000000000000';`);
    step(); // every pool is kept now
    s.play('vacuum analyze');
    const probes = (fn: string) => {
      const read =
        "select sum(idx_scan) from pg_stat_user_indexes where indexrelname in ('led_to','led_from')";
      const at = Number(s.play(`select pg_stat_force_next_flush(); ${read}`).split('\n').at(-1));
      s.play(
        `set enable_seqscan = off; set enable_hashjoin = off; begin; update ca_ledger_audit_marks set through_at = through_at - interval '1 hour';
         select 1 from ${fn}(); rollback; select pg_stat_force_next_flush();`
      );
      return Number(s.play(read)) - at;
    };
    // The planner's choice depends on size, so the order is held by the text too: on
    // production (8,570 pools) it summed every pool first, 21 s, until this fence.
    expect(
      s.play("select pg_get_functiondef('fn_ca_ledger_audit_checkpoint_advance()'::regprocedure)")
    ).toMatch(/need AS MATERIALIZED \([\s\S]*?FROM late o\s*\), sums AS \(/);
    expect(probes('advance_before')).toBeGreaterThan(3000);
    expect(probes('fn_ca_ledger_audit_checkpoint_advance')).toBeLessThan(100);
  });

  it('counts the same unstamped union games as before', () => {
    s.play(`insert into clubs values ('${id(100)}', true, '${id(100)}'), ('${id(101)}', false, '${id(100)}'), ('${id(102)}', true, null);
      insert into tables
        select row_number() over (), c, u, p, d, st
          from unnest(array['${id(100)}','${id(101)}','${id(102)}']::uuid[]) c, unnest(array[null,'${id(100)}']::uuid[]) u,
               unnest(array[null,true,false]) p, unnest(array[null,true,false]) d, unnest(array[null,'closed','deleted','running','waiting']) st;
      insert into tournaments values (1,'${id(100)}',null,null,'RUNNING'), (2,'${id(100)}',null,true,'RUNNING'), (3,'${id(100)}',null,false,'COMPLETED');`);
    const old = s.play(`select (select count(*) from tables t join clubs c on c.id = t.club_id
       where coalesce(c.is_union,false) and c.union_id is not null and t.union_id is null and coalesce(t.is_private,false) = false
         and coalesce(t.is_deleted,false) = false and t.status not in ('closed','deleted')) + 1`);
    expect(Number(old)).toBeGreaterThan(1);
    expect(s.play('select fn_union_house_club_stamp_check()')).toBe(old);
  });
});
