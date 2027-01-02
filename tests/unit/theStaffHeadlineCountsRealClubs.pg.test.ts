import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/** THE STAFF HEADLINE COUNTS REAL OPEN CLUBS (2027-01-02), with the daily figures' own rule as installed. */
const read = (file: string) => readFileSync(`supabase/migrations/${file}`, 'utf8');
const RULE = /CREATE FUNCTION smarter_private\.sp_counted_club_ids\(\)[\s\S]*?\n[$][$];/.exec(
  read('20270102063124_the_owners_daily_figures_leave_out_the_test_clubs.sql')
)![0];
const MIGRATION = read('20270102110211_the_staff_headline_counts_real_open_clubs.sql');
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

it(
  'leaves out closed clubs, test clubs, ended memberships and closed tables',
  () =>
    withScratchPostgres('headline-', ({ sql, one }) => {
      sql(`CREATE SCHEMA smarter_private; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE clubs(id uuid, owner_id uuid, lifecycle_status text); CREATE TABLE unions(id uuid);
      CREATE TABLE club_members(club_id uuid, status text, membership_lifecycle_status text);
      CREATE TABLE tables(club_id uuid, status text, is_deleted boolean);
      CREATE FUNCTION public.fn_ca_is_fixture_account(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u = '${id(9)}' $$;
      INSERT INTO clubs VALUES ('${id(1)}', '${id(7)}', 'active'), ('${id(2)}', '${id(7)}', 'retired'), ('${id(3)}', '${id(9)}', 'active');
      INSERT INTO club_members SELECT club, status, here FROM (VALUES ('${id(1)}'::uuid), ('${id(2)}'), ('${id(3)}')) c(club),
        (VALUES ('active', 'active'), ('approved', 'active'), ('pending', 'active'), ('suspended', 'departed')) m(status, here);
      INSERT INTO tables SELECT club, status, gone FROM (VALUES ('${id(1)}'::uuid), ('${id(2)}'), ('${id(3)}')) c(club),
        (VALUES ('running', false), ('waiting', true), ('closed', false)) t(status, gone);`);
      sql(RULE);
      sql(MIGRATION);
      expect(JSON.parse(one('SELECT public.fn_sp_headline_counts()'))).toEqual({
        clubs: 1,
        members: 2,
        tables: 1,
      });
    }),
  60_000
);
