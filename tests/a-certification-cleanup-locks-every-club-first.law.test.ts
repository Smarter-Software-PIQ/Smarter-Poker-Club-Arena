/**
 * A TEST ACCOUNT'S CLEANUP LOCKS EVERY CLUB BEFORE IT WRITES (alert 466773).
 *
 * 2026-12-31 21:50:44Z: "deadlock detected". The cleanup had deleted one
 * membership, which locked the union row, and then wanted the member-list lock
 * of a second club in the same union. A player joining that second club held
 * it and wanted the union row.
 *
 * Two real sessions meet at that point on a scratch PostgreSQL. The tables are
 * cut down; the lock statement is the one the migration installs.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const DIR = resolve(__dirname, '../supabase/migrations');
const migration = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) =>
      f.endsWith('_certification_cleanup_locks_every_club_before_it_writes.sql')
    )!
  ),
  'utf8'
);
const LOCKS = migration.split('$locks$')[1];

const PLAYER = '10000000-0000-4000-8000-000000000001';
const TESTER = '10000000-0000-4000-8000-000000000002';
const FIRST = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
const SECOND = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';

let db: PromoStory;

beforeAll(() => {
  db = PromoStory.empty();
  db.play(`
    ALTER DATABASE postgres SET deadlock_timeout = '100ms';
    CREATE TABLE unions (id int PRIMARY KEY, members int NOT NULL);
    CREATE TABLE club_members (club_id uuid, user_id uuid, PRIMARY KEY (club_id, user_id));
    CREATE TABLE outcome (who text, result text);
    INSERT INTO unions VALUES (1, 0);
    -- lock_club_cashier_hierarchy_mutation: the club's member list, before the row.
    CREATE FUNCTION member_list_lock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' ||
        (CASE WHEN TG_OP = 'DELETE' THEN OLD.club_id ELSE NEW.club_id END)::text, 0));
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END $$;
    CREATE TRIGGER a BEFORE INSERT OR DELETE ON club_members FOR EACH ROW EXECUTE FUNCTION member_list_lock();
    -- fn_sync_club_member_count: the union's totals, after it.
    CREATE FUNCTION union_totals() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      UPDATE unions SET members = (SELECT count(*) FROM club_members); RETURN NULL; END $$;
    CREATE TRIGGER z AFTER INSERT OR DELETE ON club_members FOR EACH ROW EXECUTE FUNCTION union_totals();
    -- Between its two deletes the cleanup lets the joiner run until it waits.
    CREATE FUNCTION let_the_joiner_in() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      PERFORM pg_advisory_lock(4242);
      FOR i IN 1..500 LOOP
        EXIT WHEN EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted);
        PERFORM pg_sleep(0.01);
      END LOOP; END $$;
    CREATE FUNCTION join_second_club() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      FOR i IN 1..500 LOOP
        EXIT WHEN EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 4242 AND granted);
        PERFORM pg_sleep(0.01);
      END LOOP;
      INSERT INTO club_members VALUES ('${SECOND}', '${PLAYER}');
      INSERT INTO outcome VALUES ('join', 'ok');
    EXCEPTION WHEN deadlock_detected THEN INSERT INTO outcome VALUES ('join', 'deadlock'); END $$;`);
}, 60_000);
afterAll(() => db?.stop());

/** Cleanup and join at the same moment, with `locks` at the top of the cleanup. */
function meet(locks: string): string[] {
  db.play(`
    TRUNCATE outcome, club_members;
    INSERT INTO club_members VALUES ('${FIRST}', '${TESTER}'), ('${SECOND}', '${TESTER}');
    CREATE OR REPLACE FUNCTION cleanup(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
${locks}
      DELETE FROM club_members WHERE user_id = p_user_id AND club_id = '${FIRST}';
      PERFORM let_the_joiner_in();
      DELETE FROM club_members WHERE user_id = p_user_id;
      INSERT INTO outcome VALUES ('cleanup', 'ok');
    EXCEPTION WHEN deadlock_detected THEN INSERT INTO outcome VALUES ('cleanup', 'deadlock'); END $$;`);
  return db
    .play(
      `\\setenv PGHOST :HOST
\\setenv PGPORT :PORT
\\setenv PGUSER :USER
\\setenv PGDATABASE :DBNAME
\\! psql -Xq -c "select join_second_club()" >/dev/null 2>&1 &
select cleanup('${TESTER}');
select pg_advisory_unlock_all();
do $$ begin for i in 1..500 loop
  exit when (select count(*) from outcome) = 2; perform pg_sleep(0.01); end loop; end $$;
select who || ' ' || result from outcome order by who;`
    )
    .split('\n')
    .filter((line) => /^(cleanup|join) /.test(line));
}

describe('a test account is removed while a player joins', () => {
  it('without the locks the two deadlock, as production did', () => {
    const said = meet('');
    expect(said).toHaveLength(2);
    expect(said.filter((line) => line.endsWith('deadlock'))).toHaveLength(1);
  }, 30_000);

  it('with the locks the migration installs, both finish', () => {
    expect(meet(LOCKS.replace('public.club_members', 'club_members'))).toEqual([
      'cleanup ok',
      'join ok',
    ]);
    expect(db.play('select members from unions')).toBe('1');
  }, 30_000);

  it('the locks go in straight after the member lane, before any row is touched', () => {
    expect(LOCKS).toMatch(/'cashier-hierarchy:' \|\| m\.club/);
    expect(LOCKS).toMatch(/ORDER BY 1/);
    expect(migration).toContain(
      "c_after constant text := E'  PERFORM public.fn_club_membership_lock(p_user_id);\\n'"
    );
    expect(migration).toContain('EXECUTE replace(v_def, c_after, c_after || c_locks);');
  });
});
