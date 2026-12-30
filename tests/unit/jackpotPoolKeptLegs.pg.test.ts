import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * A JACKPOT POOL IS READ ONCE AND RETIRES WITH ITS CLUB (2026-12-30).
 *
 * The hourly meter added up all 14.6 million legs of the union pool every run,
 * and 8,387 pools whose certification club was deleted stayed active for ever.
 * The production fn_bbj_reconcile, which reads every leg, is the oracle here:
 * the new reader must return the same reading at every step.
 */
const root = join(__dirname, '../..');
const oracle = readFileSync(
  join(root, 'scripts/ci/fixtures/bbj-audit-reads/cumulative-function-after.sql'),
  'utf8'
);
const retireBefore = readFileSync(
  join(root, 'tests/fixtures/jackpot-pools/retire-certification-club.live-20261230.sql'),
  'utf8'
);
const meterMigration = readFileSync(
  join(root, 'supabase/migrations/20261205185931_the_bbj_meter_reads_only_pools_that_moved.sql'),
  'utf8'
);
const meterAt = meterMigration.indexOf(
  'CREATE OR REPLACE FUNCTION public.fn_bbj_meter_read_moved_pools()'
);
const meterBefore = meterMigration.slice(
  meterAt,
  meterMigration.indexOf('$function$;', meterAt) + '$function$;'.length
);

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [UNION, CLUB, LEAK] = [id(1), id(2), id(3)];

const schema = `
drop schema public cascade; create schema public;
create table clubs(id uuid primary key, name text, union_id uuid, chip_treasury numeric default 0, chip_pool numeric default 0,
  promo_balance numeric default 0, insurance_balance numeric default 0, updated_at timestamptz);
create table bbj_pools(id uuid primary key, union_id uuid, club_id uuid unique, status text not null default 'active',
  created_at timestamptz not null default now(), updated_at timestamptz, hands_contributed bigint default 0,
  main_balance numeric not null default 0, backup_balance numeric not null default 0, promo_balance numeric not null default 0);
create table chip_ledger(id bigserial primary key, category text not null, amount numeric(15,2) not null,
  from_type text not null, to_type text not null, from_entity_id uuid, to_entity_id uuid,
  from_label text, to_label text, created_at timestamptz not null default now());
create table ca_bbj_pool_snapshots(id bigserial primary key, pool_id uuid not null, taken_at timestamptz not null,
  is_baseline boolean not null default false, prev_id bigint, main numeric not null, backup numeric not null, promo numeric not null,
  journal_main numeric not null default 0, journal_backup numeric not null default 0, journal_promo numeric not null default 0,
  drops_since numeric not null default 0, payouts_since numeric not null default 0, sweeps_since numeric not null default 0,
  funding_since numeric not null default 0, moves_since numeric not null default 0, write_failures integer not null default 0,
  unexplained_main numeric not null default 0, unexplained_backup numeric not null default 0, unexplained_promo numeric not null default 0,
  note text, basis_version text, unique(pool_id, taken_at));
create table ca_ledger_write_failures(occurred_at timestamptz not null, message text);
create table ca_detector_runs(detector text, detail jsonb, ran_at timestamptz default clock_timestamp());
create table incidents(pool_id uuid, amount numeric);
create table tables(club_id uuid); create table tournaments(club_id uuid); create table agents(club_id uuid);
create table club_members(club_id uuid, user_id uuid, chip_balance numeric, promo_balance numeric);
create table chip_transactions(club_id uuid); create table game_management_events(club_id uuid);
create table club_notice_access_events(club_id uuid);
create table if not exists auth.users(id uuid primary key, email text);
create or replace function auth.role() returns text language sql stable as $$select 'service_role'::text$$;
create function fn_bbj_open_pool_baseline(p uuid) returns void language sql as $$
  insert into ca_bbj_pool_snapshots(pool_id, taken_at, is_baseline, main, backup, promo)
  select b.id, clock_timestamp(), true, b.main_balance, b.backup_balance, b.promo_balance from bbj_pools b where b.id = p$$;
create function fn_ca_kill_switch_trip(d text, a numeric, m text) returns boolean language sql as $$select false$$;
create function fn_ca_raise_drift_incident(a text, b text, sev text, k text, amt numeric, e numeric, f numeric, g text, h text,
  pool uuid, i uuid, j uuid, l uuid, m uuid, n uuid, o text, p uuid[], r uuid[], s text, t boolean, u jsonb) returns uuid language sql as $$
  insert into incidents values (pool, amt) returning null::uuid$$;
create function fn_ca_declare_ledger(a text, b text, c uuid, d uuid, e text, f uuid) returns void language sql as $$select$$;
insert into clubs(id, name) values ('${id(102)}','POW'), ('${id(103)}','Leak Club'),
  ('${id(104)}','Crest Cert 1'), ('${id(105)}','Preset Crest Cert 2'), ('${id(106)}','Crest Cert 3');
insert into bbj_pools(id, union_id, club_id, hands_contributed, main_balance, backup_balance, promo_balance) values
  ('${UNION}','${id(900)}',null,9,100,50,10), ('${CLUB}',null,'${id(102)}',9,100,0,0), ('${LEAK}',null,'${id(103)}',9,0,0,0),
  ('${id(4)}',null,'${id(104)}',0,0,0,0), ('${id(5)}',null,'${id(105)}',0,0,0,0), ('${id(6)}',null,'${id(106)}',0,0,0,25),
  ('${id(7)}',null,'${id(107)}',0,0,0,0), ('${id(8)}',null,'${id(108)}',0,3,0,0), ('${id(9)}',null,'${id(109)}',4,0,0,0);
insert into ca_bbj_pool_snapshots(pool_id, taken_at, is_baseline, main, backup, promo)
  select id, now() - interval '30 days', true, main_balance, backup_balance, promo_balance from bbj_pools;
`;

let s: PromoStory;
beforeAll(() => {
  s = PromoStory.start([]);
  s.play(
    schema + oracle + (oracle.trimEnd().endsWith(';') ? '' : ';') + meterBefore + retireBefore
  );
});
afterAll(() => s?.stop());

const reading = (fn: string, pool: string) =>
  `select to_jsonb(r) - 'id' - 'taken_at' - 'note' from ${fn}('${pool}') r;`;
/** Both readers from the same previous reading; the oracle's is undone. */
const compare = (pool: string) => {
  const whole = s.play(`begin; ${reading('fn_bbj_reconcile', pool)} rollback;`);
  expect(s.play(reading('fn_bbj_read_pool_banks', pool))).toBe(whole);
  return JSON.parse(whole);
};
const leg = (cat: string, amt: number, from: string, to: string, labels: string, ago: string) => {
  const [f, t] = [from, to].map((e) => (e.includes('-') ? ['bbj_pool', `'${e}'`] : [e, 'null']));
  s.play(`insert into chip_ledger(category,amount,from_type,to_type,from_entity_id,to_entity_id,from_label,to_label,created_at)
    values ('${cat}',${amt},'${f[0]}','${t[0]}',${f[1]},${t[1]},${labels}, now() - interval '${ago}')`);
};
const MAIN = "'bbj_pools.main_balance'";
const BACKUP = "'bbj_pools.backup_balance'";
const PROMO = "'bbj_pools.promo_balance'";
const kept = () =>
  s.play(
    `select main||'/'||backup||'/'||promo from smarter_private.bbj_pool_kept_legs where pool_id='${UNION}'`
  );

describe('a jackpot pool is read once and retires with its club', () => {
  it('the old retirement left the pool active behind a deleted club', () => {
    s.play(`select fn_ca_retire_certification_club('${id(104)}','t')`);
    expect(
      s.play(
        `select status||(select count(*) from clubs where id='${id(104)}') from bbj_pools where id='${id(4)}'`
      )
    ).toBe('active0');
  });

  it('retires only empty, unused pools that have no club and no union', () => {
    s.migrate('_a_jackpot_pool_is_read_once_and_retires_with_its_club.sql');
    expect(
      s.play(
        "select string_agg(right(id::text,1), ',' order by id) from bbj_pools where status='retired'"
      )
    ).toBe('4,7');
    expect(s.play('select count(*) from smarter_private.bbj_pool_kept_legs')).toBe('0');
  });

  it('lets no player call the reader, the meter or the retirement, or read the kept legs', () => {
    for (const role of ['anon', 'authenticated']) {
      for (const fn of [
        'fn_bbj_read_pool_banks(uuid)',
        'fn_bbj_meter_read_moved_pools()',
        'fn_ca_retire_certification_club(uuid,text)',
      ]) {
        expect(s.play(`select has_function_privilege('${role}', 'public.${fn}', 'EXECUTE')`)).toBe(
          'f'
        );
      }
      expect(
        s.play(
          `select has_table_privilege('${role}', 'smarter_private.bbj_pool_kept_legs', 'SELECT')`
        )
      ).toBe('f');
    }
  });

  it('gives the same reading as adding every leg up, whole and kept', () => {
    leg('bbj_contribution', 5, 'table_stack', UNION, `null,${MAIN}`, '20 days');
    leg('bbj_contribution', 2, 'table_stack', UNION, `null,${BACKUP}`, '19 days');
    leg('bbj_payout', 3, UNION, 'player_wallet', `${MAIN},null`, '18 days');
    leg('transfer', 4, UNION, UNION, `${MAIN},null`, '17 days');
    leg('transfer', 4, UNION, UNION, `null,${BACKUP}`, '17 days');
    leg('promo', 1, UNION, 'player_wallet', `${PROMO},null`, '16 days');
    leg('bbj_contribution', 9, 'table_stack', UNION, "null,'something else'", '15 days'); // moves no bank
    leg('bbj_contribution', 7, 'table_stack', UNION, `null,${MAIN}`, '1 hour'); // too young to keep
    const first = compare(UNION);
    expect([first.journal_main, first.journal_backup, first.journal_promo]).toEqual([5, 6, -1]);
    expect(kept()).toBe('-2.00/6.00/-1.00');

    leg('bbj_contribution', 8, 'table_stack', UNION, `null,${MAIN}`, '1 second');
    leg('bbj_payout', 2, UNION, 'player_wallet', `${BACKUP},null`, '1 second');
    expect(compare(UNION).journal_main).toBe(13);

    // The boundary itself is read exactly once.
    s.play(`insert into chip_ledger(category,amount,from_type,to_type,to_entity_id,to_label,created_at)
      select 'bbj_contribution',6,'table_stack','bbj_pool','${UNION}',${MAIN},through_at
        from smarter_private.bbj_pool_kept_legs where pool_id='${UNION}'`);
    expect(compare(UNION).journal_main).toBe(19);
    // The next read keeps it, and it is still counted once.
    expect(compare(UNION).journal_main).toBe(19);
  });

  it('does not read a kept leg again, and the daily whole read corrects a wrong kept figure', () => {
    s.play(
      `update smarter_private.bbj_pool_kept_legs set main = main + 1000 where pool_id='${UNION}'`
    );
    const read = () =>
      s.play(
        `select journal_main||'|'||coalesce(note,'-') from fn_bbj_read_pool_banks('${UNION}')`
      );
    expect(read()).toBe('1019.00|-'); // proof that the kept row is what is used
    s.play(`update smarter_private.bbj_pool_kept_legs set whole_at = now() - interval '24 hours'`);
    expect(read()).toMatch(
      /^19\.00\|kept legs before .* disagreed with the whole read by main 1000\.00, backup 0\.00, promo 0\.00/
    );
    expect(compare(UNION).journal_main).toBe(19);
  });

  it('starts over when the opening balance is another one', () => {
    s.play(
      `update ca_bbj_pool_snapshots set taken_at = now() - interval '18 days 1 hour' where pool_id='${UNION}' and is_baseline`
    );
    expect(compare(UNION).journal_main).toBe(14);
  });

  it('the meter still hears a bank that moves without a leg, and only that pool', () => {
    s.play('select fn_bbj_meter_read_moved_pools()');
    s.play('truncate incidents');
    for (const step of [1, 2]) {
      s.play(`update bbj_pools set main_balance = main_balance + 5 where id='${LEAK}'`);
      s.play('select fn_bbj_meter_read_moved_pools()');
      expect(
        s.play(`select count(*)||':'||max(amount) from incidents where pool_id='${LEAK}'`)
      ).toBe(`${step}:${step * 5}.00`);
    }
    expect(s.play(`select count(*) from incidents where pool_id='${CLUB}'`)).toBe('0');
  });

  it('retires the pool with its club, and refuses while the pool holds a chip', () => {
    expect(
      s.play(`select fn_ca_retire_certification_club('${id(105)}','t')->>'pools_retired'`)
    ).toBe('1');
    expect(s.play(`select status from bbj_pools where id='${id(5)}'`)).toBe('retired');
    expect(s.refusal(`select fn_ca_retire_certification_club('${id(106)}','t')`)).toContain(
      'CERTIFICATION_POOL_HOLDS_CHIPS'
    );
    expect(s.play(`select count(*) from clubs where id='${id(106)}'`)).toBe('1');
  });
});
