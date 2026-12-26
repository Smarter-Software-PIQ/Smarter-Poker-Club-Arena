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
 * THE MONEY SUMMARY SAYS WHAT HAPPENED AND WHERE (owner order, Dan, 2026-12-25),
 * on real isolated PostgreSQL.
 *
 * On December 25 the summary read "ServerTableEngine.authoritative_hand_semantic_refusal
 * (money integrity) (...), recovered / Agents hold every handoff and are working
 * them." This replays that incident through the previous function and the new one.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const named = (end: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.endsWith(end))!), 'utf8');
const MIG = named('_the_money_summary_says_what_happened_and_where.sql');
const PREVIOUS = named('20261210073140_the_owner_hears_only_money.sql').match(
  /CREATE OR REPLACE FUNCTION smarter_private\.reliability_owner_money_summary\([\s\S]*?\$function\$[\s\S]*?\$function\$;/
)![0];

const CLUB = 'c1000000-0000-0000-0000-000000000001';
const TABLE = '3517278a-397d-420a-8843-fc6e2d389966';
const EVENT = '5e05a7f6-8e9e-4596-bba1-2a2b192fae66';
const PLAYER = 'b4d4a9ea-062c-4009-b6ca-2e6d0eda7a58';
const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;

const STUB = `
CREATE ROLE postgres SUPERUSER LOGIN; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, display_name text, username text);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, club_id uuid);
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, tournament_id uuid);
CREATE TABLE public.financial_alerts (source text, message text, context jsonb, created_at timestamptz);
CREATE TABLE smarter_private.reliability_incidents (id uuid PRIMARY KEY, title text, alertname text, status text, opened_at timestamptz,
  latest_evidence jsonb DEFAULT '{}', incident_class text DEFAULT 'money_integrity', severity text DEFAULT 'critical');
CREATE TABLE smarter_private.reliability_incident_claims (incident_id uuid, expires_at timestamptz);
CREATE TABLE smarter_private.reliability_notifications (id bigint PRIMARY KEY, state text, kind text, attempts integer DEFAULT 0, last_error text,
  message_id uuid, sent_at timestamptz, push_outbox_id uuid, push_state text, push_detail text);
CREATE TABLE smarter_private.reliability_notification_incidents (notification_id bigint, incident_id uuid);
CREATE TABLE smarter_private.reliability_owner_money_summaries (summary_date date PRIMARY KEY, notification_ids bigint[], incident_ids uuid[], body text,
  message_id uuid, push_outbox_id uuid);
CREATE TABLE smarter_private.reliability_settings (id boolean, system_sender_id uuid, owner_user_id uuid);
INSERT INTO smarter_private.reliability_settings VALUES (true, gen_random_uuid(), gen_random_uuid());
CREATE TABLE smarter_private.reliability_incident_events (incident_id uuid, kind text, detail jsonb);
CREATE TABLE public.push_outbox (id uuid DEFAULT gen_random_uuid(), recipient_user_id uuid, title text, body text, url text, event text, tag text,
  status text, related_entity_id uuid, failure_reason text);
CREATE FUNCTION smarter_private.reliability_owner_hears(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
CREATE FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('message_id', gen_random_uuid()) $$;
CREATE FUNCTION smarter_private.reliability_one_line(p_text text, p_max integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT left(btrim(regexp_replace(replace(coalesce(p_text, ''), U&'\\2014', '-'), '[[:cntrl:]]+', ' ', 'g')), p_max) $$;

INSERT INTO public.clubs VALUES ('${CLUB}','Midway Union');
INSERT INTO public.profiles VALUES ('${PLAYER}','','RiverRat');
INSERT INTO public.tournaments VALUES ('${EVENT}','Midday Free Buy (NLH)','${CLUB}');
INSERT INTO public.tables VALUES ('${TABLE}','NLH 1/2 Classic','${CLUB}',NULL);
INSERT INTO smarter_private.reliability_incidents (id,title,alertname,status,opened_at,latest_evidence) VALUES
 ('${id(1)}','ServerTableEngine.authoritative_hand_semantic_refusal (money integrity)','ServerTableEngine.authoritative_hand_semantic_refusal','recovered','2026-12-25T01:36:57Z','{"labels":{"table_id":"${TABLE}"}}'),
 ('${id(2)}','vip_signup_promo_chips (money integrity)','drift_incident:financial_alerts:vip_signup_promo_chips','escalated','2026-12-25T02:00:00Z','{"labels":{}}'),
 ('${id(3)}','Tournament.table_admission_failing (money integrity)','financial_alerts:Tournament.table_admission_failing','escalated','2026-12-25T03:00:00Z','{"labels":{}}'),
 ('${id(4)}','SomethingNew (money integrity)','SomethingNew','stale_unverified','2026-12-25T04:00:00Z','{"labels":{"table_id":"not-a-uuid"},"summary":null}');
INSERT INTO public.financial_alerts VALUES
 ('ServerTableEngine.authoritative_hand_semantic_refusal','Table ${TABLE} hand #63349800 was refused by the atomic settlement contract','{"table_id":"${TABLE}","hand_number":63349800}','2026-12-25T01:36:50Z'),
 ('vip_signup_promo_chips','A player paid the 1 USD VIP signup and their 25 promo chips were not paid.','{"user_id":"${PLAYER}"}','2026-12-25T01:59:00Z'),
 ('vip_signup_promo_chips','An older one about somebody else.','{}','2026-12-20T01:59:00Z'),
 ('Tournament.table_admission_failing','Tournament ${EVENT} table 2fdd2f88-1b8a-45fd-b35c-20d2b6cb212d has failed to start for 10 min; its seated players have no dealer. ${'And more words follow here. '.repeat(20)}','{"tournament_id":"${EVENT}"}','2026-12-25T03:00:00Z');
INSERT INTO smarter_private.reliability_incident_claims VALUES ('${id(3)}', now() + interval '1 hour'), ('${id(2)}', now() - interval '1 hour');
INSERT INTO smarter_private.reliability_notifications (id,state,kind) SELECT g,'queued','escalation' FROM generate_series(1,4) g;
INSERT INTO smarter_private.reliability_notification_incidents SELECT g, ('10000000-0000-4000-8000-00000000000'||g)::uuid FROM generate_series(1,4) g;
`;

it('tells the owner what happened, where, and whether anyone has it', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the money summary regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'money-summary-'));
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
    run('initdb', ['-D', data, '-A', 'trust', '-E', 'UTF8']);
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
    sql(PREVIOUS);
    // What he used to get.
    const send = `SELECT smarter_private.reliability_owner_money_summary('2026-12-25T15:00:00Z')->>'sent'`;
    const body = () => one('SELECT body FROM smarter_private.reliability_owner_money_summaries');
    one(send);
    expect(body()).toContain('- ServerTableEngine.authoritative_hand_semantic_refusal (money');
    expect(body()).toContain('Agents hold every handoff and are working them.');
    sql(`DELETE FROM smarter_private.reliability_owner_money_summaries; DELETE FROM public.push_outbox;
         UPDATE smarter_private.reliability_notifications SET state='queued';`);

    sql(MIG);
    expect(one(send)).toBe('1');
    const lines = body().split('\n');
    expect(lines).toEqual([
      'MONEY INTEGRITY DAILY SUMMARY, Dec 25, 2026 (Chicago)',
      '4 new critical money-integrity incidents since the last summary:',
      '- A hand could not be saved, so none of its chips moved (table NLH 1/2 Classic, Midway Union, hand 63349800). First seen Dec 24 7:36 PM. It has cleared.',
      '- A player paid the 1 USD VIP signup and their 25 promo chips were not paid (player RiverRat). First seen Dec 24 8:00 PM. Still open, and no agent has claimed it.',
      expect.stringMatching(
        /^- Tournament Midday Free Buy \(NLH\) table has failed to start for 10 min; .*\.\.\. \(Midway Union\)\. First seen Dec 24 9:00 PM\. An agent is working on it\.$/
      ),
      '- SomethingNew. First seen Dec 24 10:00 PM. It stopped firing but nobody has confirmed the fix.',
    ]);
    // Once a day, one push.
    expect(one(send)).toBe('0');
    expect(one('SELECT count(*) FROM public.push_outbox')).toBe('1');

    // Details that cannot be read never cost him the line.
    sql('ALTER TABLE public.financial_alerts RENAME TO gone;');
    expect(one(`SELECT smarter_private.ca_owner_money_incident_line('${id(2)}')`)).toBe(
      'vip_signup_promo_chips. First seen Dec 24 8:00 PM. Still open, and no agent has claimed it.'
    );
    sql('ALTER TABLE public.gone RENAME TO financial_alerts;');

    // Twenty long ones still fit one message, and it says how many are left out.
    sql(`DELETE FROM smarter_private.reliability_owner_money_summaries;
         INSERT INTO smarter_private.reliability_incidents (id,title,alertname,status,opened_at,latest_evidence)
           SELECT ('20000000-0000-4000-8000-0000000000'||lpad(g::text,2,'0'))::uuid, 'x', 'Tournament.table_admission_failing', 'escalated', '2026-12-25T03:00:00Z', '{}'
             FROM generate_series(1,20) g;
         INSERT INTO smarter_private.reliability_notifications (id,state,kind) VALUES (9,'queued','escalation');
         INSERT INTO smarter_private.reliability_notification_incidents
           SELECT 9, id FROM smarter_private.reliability_incidents WHERE title = 'x';`);
    expect(one(send)).toBe('1');
    expect(body().length).toBeLessThanOrEqual(2000);
    expect(body()).toMatch(/\nAnd 14 more\.$/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
