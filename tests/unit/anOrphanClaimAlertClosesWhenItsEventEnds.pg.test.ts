import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { PromoStory } from '../helpers/promoStory';

/**
 * AN ORPHAN CLAIM ALERT CLOSES WHEN ITS EVENT ENDS, on real PostgreSQL (2027-01-01).
 *
 * tests/an-orphan-claim-alert-closes-when-its-event-ends.law.test.ts reads the migration's words and a
 * marker. A rewrite of the resolver that keeps the marker and breaks the rule passed it. Here the
 * resolver is built the way production's was, byte for byte, every later migration is carried onto it,
 * and the two statements that close tournament alarms are cut out of it and run.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const NAME = 'fn_resolve_settled_financial_alerts';
const SIGNATURE = `public.${NAME}(boolean,integer)`;
const FIXED = '20261231082549';
/** The edits since the body the fixture holds, each by its migration and its DO tag. */
const EDITS = [
  ['20261111224606', 'install'],
  ['20261216170723', 'patch_resolve_alerts'],
  ['20261216225331', 'patch_resolve_overlay'],
  [FIXED, 'patch'],
];
/** What production's function hashed to on January 1, and what the fix pins. */
const PRODUCTION = '4dbd832af4425752ee0d2377a25976f5';

const edit = ([version, tag]: string[]) => {
  const file = readdirSync(DIR).find((f) => f.startsWith(version))!;
  const sql = readFileSync(resolve(DIR, file), 'utf8');
  const from = sql.indexOf(`DO $${tag}$`);
  const to = sql.indexOf(`$${tag}$;`, from);
  if (from < 0 || to < 0) throw new Error(`${file} has no ${tag} block`);
  return `${sql.slice(from, to)}$${tag}$;`;
};
const between = (text: string, from: string, to: string, what: string) => {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a);
  if (a < 0 || b < 0)
    throw new Error(`the resolver no longer holds ${what} where this proof reads it`);
  return text.slice(a, b);
};

const SOURCE = 'GameServer.tournament_orphan_claim_exhausted';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Each tournament: its status, its lease's age in seconds, and minutes since its last hand. The alert is 10 minutes old. */
const CASES: Array<{
  says: string;
  status: string | null;
  lease: number | null;
  hand: number | null;
  closes: false | string;
}> = [
  { says: 'completed', status: 'COMPLETED', lease: null, hand: null, closes: 'reached COMPLETED' },
  { says: 'cancelled', status: 'CANCELLED', lease: null, hand: null, closes: 'reached CANCELLED' },
  {
    says: 'held by a live engine and dealing since',
    status: 'RUNNING',
    lease: 0,
    hand: 1,
    closes: 'is held by a live engine lease',
  },
  { says: 'held, no hand since', status: 'RUNNING', lease: 0, hand: 30, closes: false },
  { says: 'held, no hand at all', status: 'RUNNING', lease: 0, hand: null, closes: false },
  { says: 'dealing, no lease', status: 'RUNNING', lease: null, hand: 1, closes: false },
  { says: 'dealing, a stale lease', status: 'RUNNING', lease: 3600, hand: 1, closes: false },
  { says: 'running, neither', status: 'RUNNING', lease: null, hand: null, closes: false },
  { says: 'not a tournament we know', status: null, lease: null, hand: null, closes: false },
];

describe('an orphan claim alert closes when its event ends', () => {
  let db: PromoStory;
  let installed = '';
  let preview = '';
  let update = '';

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE TABLE public.tournaments (id uuid PRIMARY KEY, status text, ended_at timestamptz);
      CREATE TABLE public.tables (id uuid PRIMARY KEY, tournament_id uuid, status text);
      CREATE TABLE public.hand_atomic_commits (table_id uuid, hand_number bigint, committed_at timestamptz);
      CREATE TABLE public.engine_tournament_leases (tournament_id uuid PRIMARY KEY, heartbeat_at timestamptz);
      CREATE TABLE public.financial_alerts (id uuid PRIMARY KEY, severity text, source text, message text, context jsonb,
        created_at timestamptz, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text);
      CREATE FUNCTION public.fn_engine_lease_stale_seconds() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 45 $$;
      SET check_function_bodies = off;
      ${readFileSync(resolve(ROOT, 'scripts/ci/fixtures/financial-alerts-proven-over/resolver-preimage.sql'), 'utf8')};
      ${EDITS.map(edit).join('\n')}`);
    installed = db.play(`SELECT pg_get_functiondef('${SIGNATURE}'::regprocedure)`);

    const body = carriedPast(FIXED, NAME, installed);
    const rule = between(
      body,
      '  -- CLASS 5: a tournament operational alarm',
      '  -- CLASS 5B:',
      'CLASS 5'
    );
    const where = between(
      rule,
      '     WHERE a.resolved IS NOT TRUE\n',
      '     ORDER BY a.created_at, a.id\n',
      'the preview'
    );
    preview = `SELECT a.context->>'case' FROM public.financial_alerts a, public.tournaments t ${where} ORDER BY 1`;
    update =
      `${between(rule, 'UPDATE public.financial_alerts a', '      RETURNING a.id\n', 'the UPDATE')}`.replace(
        'a.id = ANY(v_ops_ids)',
        'true'
      );
    expect(`${preview}${update}`).not.toMatch(/\b(v_[a-z_]+|p_apply|p_limit)\b/);

    db.play(
      CASES.map(({ says, status, lease, hand }, n) =>
        [
          status && `INSERT INTO public.tournaments (id, status) VALUES ('${id(n)}', '${status}');`,
          `INSERT INTO public.tables VALUES ('${id(n)}', '${id(n)}', 'running');`,
          lease !== null &&
            `INSERT INTO public.engine_tournament_leases VALUES ('${id(n)}', now() - interval '${lease} seconds');`,
          hand !== null &&
            `INSERT INTO public.hand_atomic_commits VALUES ('${id(n)}', 1, now() - interval '${hand} minutes');`,
          `INSERT INTO public.financial_alerts (id, severity, source, context, created_at) VALUES ('${id(n)}', 'critical', '${SOURCE}',
             jsonb_build_object('tournament_id', '${id(n)}', 'case', '${says}'), now() - interval '10 minutes');`,
        ]
          .filter(Boolean)
          .join('\n')
      ).join('\n')
    );
  }, 60_000);
  afterAll(() => db?.stop());

  it("is proved on production's own function", () => {
    expect(db.play(`SELECT md5(pg_get_functiondef('${SIGNATURE}'::regprocedure))`)).toBe(
      PRODUCTION
    );
  });

  it('the preview names exactly the alerts whose event is over or dealing under an engine', () => {
    expect(db.play(`${preview};`).split('\n')).toEqual(
      CASES.filter((c) => c.closes)
        .map((c) => c.says)
        .sort()
    );
  });

  // Every alert is handed to the UPDATE: its own copy of the rule decides, not the preview's list.
  it('the UPDATE closes exactly those, and says why', () => {
    const said = JSON.parse(
      db.play(`BEGIN; SET client_min_messages = error; ${update};
        SELECT jsonb_object_agg(context->>'case', CASE WHEN resolved THEN resolution END) FROM public.financial_alerts; ROLLBACK;`)
    ) as Record<string, string | null>;
    for (const { says, closes } of CASES) {
      if (closes) expect(said[says], says).toContain(closes);
      else expect(said[says], says).toBeNull();
    }
  });
});
