import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A CLUB'S GAMES NEVER WAIT ON BILLING (owner, 2026-12-30), on real isolated
 * PostgreSQL, with the enforcement switch turned ON.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIG = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) => f.endsWith('_billing_never_stops_a_club_adding_games.sql'))!
  ),
  'utf8'
);
const CLUB = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';

/** Production's function, byte for byte, on 2026-12-31 (md5 c2055aa6). */
const INSTALLED = `CREATE OR REPLACE FUNCTION public.fn_ca_commerce_admission_decide(p_scope_kind text, p_scope_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_settings public.ca_commerce_settings;
  v_enforced boolean;
  v_in_trial boolean;
  v_ent public.ca_commerce_entitlements;
  v_kind text;
  v_allowed boolean;
  v_reason text;
  v_roster integer;
BEGIN
  SELECT * INTO v_settings FROM public.ca_commerce_settings WHERE id = 1;
  v_enforced := v_settings.admission_enforced_from IS NOT NULL AND v_settings.admission_enforced_from <= now();
  IF p_scope_kind = 'club' AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_scope_id AND COALESCE(c.is_platform, false)) THEN
    RETURN jsonb_build_object('allowed', true, 'would_allow', true, 'enforced', v_enforced, 'reason', 'platform_scope');
  END IF;
  v_in_trial := public.fn_ca_commerce_in_trial(p_scope_kind, p_scope_id);
  v_kind := CASE p_action
    WHEN 'approve_member' THEN 'capacity'
    WHEN 'join_member' THEN 'capacity'
    WHEN 'open_table' THEN 'capacity'
    WHEN 'create_tournament' THEN 'capacity'
    WHEN 'union_tools' THEN 'union_back_office'
    WHEN 'club_insurance' THEN 'club_insurance_module'
    WHEN 'union_insurance' THEN 'union_insurance_module'
    ELSE NULL END;
  IF v_kind IS NULL THEN
    RETURN jsonb_build_object('allowed', true, 'would_allow', true, 'enforced', v_enforced, 'reason', 'unpriced_action');
  END IF;
  SELECT * INTO v_ent FROM public.ca_commerce_entitlements e
   WHERE e.scope_kind = p_scope_kind AND e.scope_id = p_scope_id AND e.kind = v_kind AND e.state = 'effective'
     AND e.starts_at <= now() AND (e.ends_at IS NULL OR e.ends_at > now())
   ORDER BY e.ends_at DESC NULLS FIRST LIMIT 1;
  IF v_in_trial THEN
    v_allowed := true; v_reason := 'trial';
  ELSIF v_ent.id IS NULL THEN
    v_allowed := false; v_reason := 'no_effective_entitlement';
  ELSIF p_action IN ('approve_member', 'join_member') THEN
    v_roster := public.fn_ca_commerce_roster_count(p_scope_id);
    v_allowed := v_roster < v_ent.capacity;
    v_reason := CASE WHEN v_allowed THEN 'within_capacity' ELSE 'capacity_reached' END;
  ELSE
    v_allowed := true; v_reason := 'entitled';
  END IF;
  RETURN jsonb_build_object('allowed', v_allowed OR NOT v_enforced, 'would_allow', v_allowed, 'enforced', v_enforced,
    'reason', v_reason, 'entitlement_id', v_ent.id, 'capacity', v_ent.capacity, 'roster_count', v_roster, 'trial', v_in_trial);
END $function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.ca_commerce_settings (id integer PRIMARY KEY, admission_enforced_from timestamptz);
INSERT INTO public.ca_commerce_settings VALUES (1, now() - interval '1 day');
CREATE TABLE public.ca_commerce_entitlements (id uuid, scope_kind text, scope_id uuid, kind text, state text,
  starts_at timestamptz, ends_at timestamptz, capacity integer);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, is_platform boolean);
INSERT INTO public.clubs VALUES ('${CLUB}', false);
CREATE FUNCTION public.fn_ca_commerce_in_trial(text, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_commerce_roster_count(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 4 $$;
${INSTALLED}
REVOKE ALL ON FUNCTION public.fn_ca_commerce_admission_decide(text,uuid,text) FROM PUBLIC;
`;

it('allows a club its games with enforcement on, and records what it would have said', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the club games billing regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'billing-games-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(STUB);
    const ask = (action: string, scope = 'club') =>
      one(`SELECT concat_ws(' ', d->>'allowed', d->>'would_allow', d->>'enforced', d->>'reason')
        FROM public.fn_ca_commerce_admission_decide('${scope}','${CLUB}','${action}') d`);
    const refused = 'false false true no_effective_entitlement';
    expect(ask('open_table'), 'the danger: one setting stops every club').toBe(refused);
    expect(ask('create_tournament')).toBe(refused);

    sql(MIG);
    const allowed = 'true false true no_effective_entitlement';
    expect(ask('open_table')).toBe(allowed);
    expect(ask('create_tournament')).toBe(allowed);
    // Only a club's games: everything else keeps its answer.
    expect(ask('join_member')).toBe(refused);
    expect(ask('club_insurance')).toBe(refused);
    expect(ask('union_tools', 'union')).toBe(refused);
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
