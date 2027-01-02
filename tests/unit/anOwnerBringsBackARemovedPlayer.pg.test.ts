import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * AN OWNER BRINGS BACK A PLAYER HE REMOVED (2027-01-02), on real isolated PostgreSQL, with the
 * guard that refuses every other write to a departed membership.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const MIGRATION = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((name) => name.endsWith('_brings_back_a_player_he_removed.sql'))!
  ),
  'utf8'
);
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, AGENT, CLUB, PAT, BANNED, LEFT, BUSY, STAYED, CLOSED, GONE] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
].map(id);

const SCHEMA = String.raw`
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT coalesce(current_setting('app.signed_out', true), '') <> 'yes' $$;
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, owner_id uuid, lifecycle_status text DEFAULT 'active');
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, status text);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text, is_active boolean,
    agent_id uuid, nickname text, notes text, player_rakeback_pct numeric, joined_at timestamptz DEFAULT '2026-09-01',
    membership_lifecycle_status text DEFAULT 'active', departed_at timestamptz, departed_by uuid, departure_reason text,
    updated_at timestamptz, PRIMARY KEY (club_id, user_id));
  CREATE TABLE public.audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid,
    club_id uuid, before_state jsonb, after_state jsonb, reason text, created_at timestamptz DEFAULT clock_timestamp());
  CREATE FUNCTION public.is_club_admin(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.clubs WHERE id = c AND owner_id = u) $$;
  CREATE FUNCTION public.fn_audit_actor_role(c uuid, u uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'owner' $$;
  CREATE FUNCTION public.fn_club_membership_lock(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
  CREATE FUNCTION public.fn_club_membership_cap() RETURNS integer LANGUAGE sql AS $$ SELECT 10 $$;
  CREATE FUNCTION public.fn_club_membership_count(u uuid, c uuid) RETURNS integer LANGUAGE sql AS $$
    SELECT CASE WHEN u = '${BUSY}' THEN 10 ELSE 1 END $$;
  CREATE FUNCTION public.fn_ca_commerce_admit(k text, c uuid, action text, door text, u uuid) RETURNS jsonb LANGUAGE sql AS $$
    SELECT CASE WHEN current_setting('app.no_room', true) = 'yes' THEN '{"allowed":false,"message":"This Club Is Full"}'::jsonb
      ELSE '{"allowed":true}' END $$;
  -- As on production: a departed row is written by nobody but the lifecycle doors.
  CREATE FUNCTION guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF OLD.membership_lifecycle_status = 'departed'
       AND coalesce(current_setting('app.club_membership_lifecycle_write', true), '') NOT IN ('depart', 'rejoin') THEN
      RAISE EXCEPTION 'MEMBERSHIP_DEPARTED'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER guard BEFORE UPDATE ON public.club_members FOR EACH ROW EXECUTE FUNCTION guard();
  INSERT INTO profiles VALUES ('${PAT}', 'active'), ('${GONE}', 'deleted');
  INSERT INTO clubs VALUES ('${CLUB}', '${OWNER}', 'active'), ('${CLOSED}', '${OWNER}', 'retired');
  INSERT INTO club_members(club_id, user_id, status, is_active, agent_id, nickname, notes, player_rakeback_pct,
      membership_lifecycle_status, departed_at, departed_by, departure_reason)
    SELECT c::uuid, u::uuid, 'suspended', false, '${AGENT}', 'Patty', 'Pays On Fridays', 0.15, 'departed', now(), '${OWNER}', why
      FROM (VALUES ('${CLUB}', '${PAT}', 'Removed By Club Staff'), ('${CLUB}', '${BANNED}', 'Removed By Club Staff'),
        -- Removed by staff, and closed his whole account afterwards: the reason stays as it was.
        ('${CLUB}', '${GONE}', 'Removed By Club Staff'), ('${CLUB}', '${BUSY}', 'Removed By Club Staff'), ('${CLUB}', '${LEFT}', 'Account Deleted'),
        ('${CLOSED}', '${PAT}', 'Removed By Club Staff')) v(c, u, why);
  INSERT INTO club_members(club_id, user_id, status, is_active) VALUES ('${CLUB}', '${STAYED}', 'active', true);
  INSERT INTO audit_trail(action, target_id, club_id, before_state, created_at) VALUES
    ('depart_club_member', '${PAT}', '${CLUB}', '{"status":"banned"}', '2026-10-01'),
    ('depart_club_member', '${PAT}', '${CLUB}', '{"status":"active"}', '2026-12-01'),
    ('depart_club_member', '${BANNED}', '${CLUB}', '{"status":"banned"}', '2026-12-01');`;

it(
  'the same membership comes back, once, and only for staff and only for a player staff removed',
  () =>
    withScratchPostgres('bring-back-', ({ sql, one }) => {
      sql(SCHEMA);
      sql(MIGRATION);
      const back = (user: string, { as = OWNER, club = CLUB, set = '' } = {}) =>
        JSON.parse(
          one(`SELECT set_config('request.jwt.claims', '{"sub":"${as}"}', false);
          ${set}
          SELECT public.fn_bring_back_club_member('${club}', '${user}')`)
            .split('\n')
            .at(-1)!
        );
      const row = (user: string) =>
        JSON.parse(
          one(
            `SELECT to_jsonb(m) - 'updated_at' FROM club_members m WHERE club_id = '${CLUB}' AND user_id = '${user}'`
          )
        );
      const refusals: [object, RegExp][] = [
        [back(PAT, { as: STAYED }), /Only Club Staff/],
        [back(LEFT), /Left By Themselves/],
        [back(GONE), /Closed Their Account/],
        [back(BUSY), /As Many Clubs/],
        [back(AGENT), /Never A Member/],
        [back(PAT, { club: CLOSED }), /Is Closed/],
        [back(PAT, { set: "SET app.no_room = 'yes';" }), /This Club Is Full/],
      ];
      for (const [answer, why] of refusals) {
        expect(answer).toMatchObject({ success: false, error: expect.stringMatching(why) });
      }
      expect(() => back(PAT, { set: "SET app.signed_out = 'yes';" })).toThrow(/SESSION_REVOKED/);
      expect(row(PAT).membership_lifecycle_status).toBe('departed');
      expect(row(GONE).membership_lifecycle_status).toBe('departed');

      const before = row(PAT);
      expect(back(PAT)).toMatchObject({ success: true, already_back: false, role: 'player' });
      expect(row(PAT)).toEqual({
        ...before,
        status: 'active',
        is_active: true,
        membership_lifecycle_status: 'active',
        departed_at: null,
        departed_by: null,
        departure_reason: null,
      });
      expect(back(PAT)).toMatchObject({ success: true, already_back: true });
      expect(
        one("SELECT count(*) FROM audit_trail WHERE reason = 'Brought Back By Club Staff'")
      ).toBe('1');

      // A ban is not lifted by a removal and a return.
      expect(back(BANNED)).toMatchObject({ success: true, status: 'banned' });
      expect(row(BANNED).status).toBe('banned');
      expect(back(STAYED)).toMatchObject({ success: true, already_back: true });
      expect(
        one(
          `SELECT has_function_privilege('anon', 'public.fn_bring_back_club_member(uuid,uuid)', 'EXECUTE')`
        )
      ).toBe('f');
    }),
  120_000
);
