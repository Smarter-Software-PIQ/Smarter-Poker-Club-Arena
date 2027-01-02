/**
 * LAW: a money finding of any real club reaches the owner, and a club of the release checks is left out by
 * whose club it is, never by a name or a list (2027-01-02).
 *
 * The one door of every finding held a list: Midway Union's clubs and Deep Stack Society. A finding about
 * any other club, a club on its own included, was dropped with no row, no warning and no count. On real
 * PostgreSQL, over the bodies production held (the migration checks each by md5 before it changes it).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from './helpers/alertWriters';
import { carryForward } from './helpers/carryForward';
import { migration, type OwnerAlertRoute } from './helpers/ownerAlertRoute';

const LIVE = readFileSync(
  resolve(__dirname, 'fixtures/every-clubs-finding/live-20270102.sql'),
  'utf8'
);
const FILE = '_a_money_finding_of_any_real_club_reaches_the_owner.sql';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, TESTER, GONE] = [1, 2, 3].map(id);
const MIDWAY = 'fade0000-0000-0000-0000-000000000001';
const TEST_UNION = id(20);
const [IN_UNION, ALONE, TEST, OLD_TEST, NAMED_LIKE_ONE, ORPHAN] = [11, 12, 13, 14, 15, 16].map(id);
const NOWHERE = id(99);

let db: OwnerAlertRoute;
let n = 0;
/** Raises one finding through the real door: was it filed, and how many times was the owner told? */
const raise = (named: string, metadata = '{}') => {
  const key = `finding-${++n}`;
  db.sql(`SELECT public.fn_ca_raise_drift_incident('a_check_of_the_books', 'ledger_imbalance', 'critical', '${key}', 5000,
            p_layer => 'ledger'${named ? `, ${named}` : ''}, p_metadata => '${metadata}'::jsonb);`);
  const answer = db.one(`SELECT count(DISTINCT i.id) || ' filed, ' || count(n.id) || ' told'
      FROM public.ca_drift_incidents i LEFT JOIN public.notifications n ON n.data ->> 'incident_id' = i.id::text
     WHERE i.dedupe_key = '${key}'`);
  // Each finding is weighed on its own, not as a storm.
  db.sql(
    `UPDATE public.ca_drift_incidents SET status = 'resolved', created_at = now() - interval '1 hour';`
  );
  return answer;
};
const club = (c: string) => raise(`p_club_id => '${c}'`);
const counted = () =>
  db.one(
    `SELECT string_agg(right(x::text, 2), ',' ORDER BY right(x::text, 2)) FROM unnest(smarter_private.sp_counted_club_ids()) x`
  );
/** The drill's own proof of the door, as written in the function: PASS or why not. */
const drillArm = () => {
  const text = db.one(`SELECT pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)`);
  const declared = text.match(/^ {2}c_(?:other|test)_club .*$/gm)!.join('\n');
  const from = text.indexOf("'fn_ca_alarm_drill','unknown','critical','alarm-drill-scope-probe'");
  const call = text.slice(text.lastIndexOf('PERFORM', from), text.indexOf(';', from) + 1);
  return db.one(`DO $arm$ DECLARE ${declared} BEGIN ${call} END $arm$;
    SELECT CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'the door let it in' END FROM public.ca_drift_incidents WHERE dedupe_key = 'alarm-drill-scope-probe'`).split('\n').at(-1); // prettier-ignore
};

const before: Record<string, string> = {};
beforeAll(() => {
  db = startAlertWriters('every-clubs-finding');
  installResolvers(db);
  installHandWatch(db);
  installMoneyChecks(db);
  db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
  db.sql(migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'));
  db.sql(migration('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql'));
  db.sql(`SET check_function_bodies = off; CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE IF NOT EXISTS public.ca_cert_accounts (user_id uuid, active boolean);
    CREATE TABLE IF NOT EXISTS public.union_clubs (union_id uuid, club_id uuid);
    CREATE TABLE IF NOT EXISTS public.union_admins (union_id uuid, user_id uuid);
    CREATE OR REPLACE FUNCTION public.fn_union_overseer_of_record(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email text, ADD COLUMN IF NOT EXISTS is_admin boolean;
    ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS role text, ADD COLUMN IF NOT EXISTS membership_lifecycle_status text;
    DROP FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb);
    DROP FUNCTION public.fn_ca_is_fixture_account(uuid) CASCADE;
    DROP FUNCTION public.fn_ca_is_cert_account(uuid) CASCADE;
    DROP FUNCTION public.fn_ca_reserved_certification_identity(uuid) CASCADE;
    DROP FUNCTION smarter_private.fn_accounting_party_is_certification_only(text, uuid) CASCADE;
    ${LIVE}
    DROP TRIGGER IF EXISTS incidents_stay ON public.ca_drift_incidents;
    CREATE TRIGGER incidents_stay BEFORE INSERT ON public.ca_drift_incidents
      FOR EACH ROW EXECUTE FUNCTION public.fn_ca_incidents_stay_in_midway();
    INSERT INTO auth.users VALUES ('${OWNER}', 'ann@gmail.com'), ('${TESTER}', 'club-create-cert-1@smarter-poker.invalid');
    INSERT INTO public.profiles (id, is_horse, email) VALUES ('${OWNER}', false, 'ann@gmail.com'),
      ('${TESTER}', false, 'club-create-cert-1@smarter-poker.invalid'),
      -- The release checks delete their own account when they end; only the profile is left.
      ('${GONE}', false, 'ca-customization-cert-postdeploy-9@example.invalid');
    INSERT INTO public.unions (id, owner_id) VALUES ('${MIDWAY}', '${OWNER}'), ('${TEST_UNION}', '${TESTER}') ON CONFLICT DO NOTHING;
    DELETE FROM public.clubs;
    INSERT INTO public.clubs (id, name, owner_id, union_id) VALUES
      ('${IN_UNION}', 'In The Union', '${OWNER}', '${MIDWAY}'), ('${ALONE}', 'On Its Own', '${OWNER}', NULL),
      ('${TEST}', 'Cert RH', '${TESTER}', NULL), ('${OLD_TEST}', 'Cert RH', '${GONE}', NULL),
      ('${NAMED_LIKE_ONE}', 'Cert RH', '${OWNER}', NULL), ('${ORPHAN}', 'No Owner Left', '${NOWHERE}', NULL);
    INSERT INTO public.tables (id, club_id) VALUES ('${id(31)}', '${ALONE}'), ('${id(32)}', '${TEST}');
    INSERT INTO public.tournaments (id, club_id) VALUES ('${id(41)}', '${ALONE}'), ('${id(42)}', '${OLD_TEST}');`);
  // What was wrong, on the same database.
  before.union = club(IN_UNION);
  before.alone = club(ALONE);
  before.named = club(NAMED_LIKE_ONE);
  before.nowhere = raise('');
  before.counted = counted();
  db.sql(migration(FILE));
  // The same cases run on what any later migration makes of these functions.
  carryForward({ play: (text) => db.one(text) }, FILE);
}, 120_000);
afterAll(() => db?.stop());

it('was filed and told for a union club, and dropped for a club on its own', () => {
  expect(before.union).toMatch(/^1 filed, [1-9]\d* told$/);
  expect(before.alone).toBe('0 filed, 0 told');
  expect(before.named).toBe('0 filed, 0 told');
  expect(before.nowhere).toBe(before.union);
});

it('is filed and told for a club on its own exactly as for a union club', () => {
  expect(club(IN_UNION)).toBe(before.union);
  for (const answer of [
    club(ALONE),
    club(NAMED_LIKE_ONE),
    club(ORPHAN),
    raise(''),
    raise(`p_table_id => '${id(31)}'`),
    raise(`p_tournament_id => '${id(41)}'`),
    raise('', `{"club_id": "${ALONE}"}`),
    raise(`p_union_id => '${MIDWAY}'`),
  ])
    expect(answer).toBe(before.union);
});

it('is left out only when every place it names belongs to the release checks', () => {
  for (const answer of [
    club(TEST),
    club(OLD_TEST),
    raise(`p_table_id => '${id(32)}'`),
    raise(`p_tournament_id => '${id(42)}'`),
    raise('', `{"club_id": "${TEST}"}`),
    raise(`p_union_id => '${TEST_UNION}'`),
    raise(`p_club_id => '${TEST}', p_union_id => '${TEST_UNION}'`),
  ])
    expect(answer).toBe('0 filed, 0 told');
  // A real club beside a test one, a place nobody can find and an id that is not one are never dropped.
  for (const answer of [
    raise(`p_club_id => '${ALONE}', p_table_id => '${id(32)}'`),
    club(NOWHERE),
    raise(`p_table_id => '${NOWHERE}'`),
    raise('', '{"club_id": "all", "union_id": ""}'),
  ])
    expect(answer).toBe(before.union);
});

it('asks the same rule in the daily figures and in the drill of the door', () => {
  // The club whose temporary owner was deleted (14) was counted as business.
  expect(before.counted).toBe('01,11,12,14,15,16,20');
  expect(counted()).toBe('01,11,12,15,16,20');
  expect(drillArm()).toBe('PASS');
  expect(
    db.one(
      `SELECT has_function_privilege('authenticated', 'smarter_private.club_is_a_test(uuid)', 'EXECUTE')`
    )
  ).toBe('f');
});

it('holds no list: neither function names a club, a union or a horse', () => {
  for (const name of ['public.fn_ca_is_midway_scope', 'smarter_private.club_is_a_test']) {
    const text = db.one(`SELECT pg_get_functiondef('${name}'::regproc)`).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|is_horse|\.name\b/i);
  }
});
