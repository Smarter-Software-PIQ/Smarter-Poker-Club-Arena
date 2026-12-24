/**
 * LAW: A ROUTINE PROMO RECORD OR A HORSE PAIR IS NOT CHIP DUMPING (2026-12-22).
 *
 * Dan, 2026-12-22: "there can never be collusion if its against a horse".
 *
 * WHY THIS BROKE: 20261206184148 made any unreleased ca_promo_integrity_cases
 * row a chip-dumping disqualification, and put that check in front of the 25
 * signup chips. fn_ca_promo_integrity_accept_hand writes such a row for every
 * winner of a hand in which a player lost more than half of their promo chips;
 * in a multi-way pot it can attribute nothing and writes 'evidence_only' with
 * amount 0. On 2026-12-22 Quincy8524 paid the 1 USD VIP signup and was refused
 * his 25 chips over one six-handed pot, three other players were blocked the
 * same way and three Bankroll Challenges were ended. The workers scan had also
 * filed 426,000 open collusion rows naming a Horse.
 *
 * Runs the shipped migration on a real scratch PostgreSQL, starting from the
 * body 20261218143127 installed, and shows that body disqualifying the same
 * player first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const OLD = read('_beating_a_horse_never_costs_a_paid_vip_reward.sql');
const NEW = read('_a_routine_promo_record_or_a_horse_pair_is_not_chip_dumping.sql');
const oldAt = OLD.indexOf(
  'CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping('
);
const oldFunction = OLD.slice(oldAt, OLD.indexOf('$dumping$;', oldAt) + '$dumping$;'.length);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const P1 = '00000000-0000-0000-0000-0000000000a1';
const P2 = '00000000-0000-0000-0000-0000000000a2';
const P3 = '00000000-0000-0000-0000-0000000000a3';
const P4 = '00000000-0000-0000-0000-0000000000a4';
const P5 = '00000000-0000-0000-0000-0000000000a5';
const H1 = '00000000-0000-0000-0000-0000000000b1';
const H2 = '00000000-0000-0000-0000-0000000000b2';
const QUINCY = '85326e8f-65f1-4f85-ba99-083b165b3f8c';
const OWNER_PAYMENT = 'd1eeb800-43b7-4da7-b896-b7a20df6dcd8';
const KINGS_CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';

const blocked = (user: string) =>
  psql(`SELECT smarter_private.bankroll_challenge_has_chip_dumping('${user}');`) === 't';
const promoCase = (from: string, to: string, amount: number, attribution: string) =>
  `INSERT INTO public.ca_promo_integrity_cases
     (hand_id, source_club_id, source_user_id, club_id, recipient_id, amount, evidence)
   VALUES (gen_random_uuid(), gen_random_uuid(), '${from}', gen_random_uuid(), '${to}', ${amount},
           jsonb_build_object('attribution', '${attribution}'));`;
const pair = (a: string, b: string, pattern: string, copies = 1) =>
  `INSERT INTO public.collusion_tracking
     (player_a, player_b, pattern_type, suspicion_score, window_start, window_end)
   SELECT '${a}', '${b}', '${pattern}', 90, now(), now() FROM generate_series(1, ${copies});`;
const flag = (player: string, reason: string) =>
  `INSERT INTO public.anti_cheat_flags (player_id, flag_type, reason)
   VALUES ('${player}', 'collusion', '${reason}');`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-not-chip-dumping-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${P1}', false), ('${P2}', false), ('${P3}', NULL), ('${P4}', false), ('${P5}', false),
      ('${H1}', true), ('${H2}', true), ('${QUINCY}', false);
    CREATE TABLE public.ca_bankroll_challenge_entries (user_id uuid, status text, ended_reason text);
    CREATE TABLE public.collusion_tracking (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scan_date date NOT NULL DEFAULT CURRENT_DATE,
      player_a uuid NOT NULL, player_b uuid, pattern_type text NOT NULL,
      suspicion_score smallint NOT NULL, evidence jsonb NOT NULL DEFAULT '{}',
      window_start timestamptz NOT NULL, window_end timestamptz NOT NULL,
      status text NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'reviewed', 'cleared', 'actioned')),
      reviewed_by uuid, reviewed_at timestamptz, notes text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.anti_cheat_flags (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid NOT NULL, club_id uuid,
      table_id uuid, flag_type text NOT NULL, reason text NOT NULL,
      severity text NOT NULL DEFAULT 'medium', status text NOT NULL DEFAULT 'open',
      reviewed_by uuid, reviewed_at timestamptz, review_notes text,
      flagged_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.ca_promo_integrity_cases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hand_id uuid NOT NULL,
      source_club_id uuid NOT NULL, source_user_id uuid NOT NULL, club_id uuid NOT NULL,
      recipient_id uuid NOT NULL, amount numeric NOT NULL CHECK (amount >= 0),
      evidence jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE public.ca_promo_integrity_releases (case_id uuid);
    CREATE TABLE public.chip_ledger (
      id uuid PRIMARY KEY, to_entity_id uuid, amount numeric, club_id uuid, status text,
      created_at timestamptz DEFAULT now());
    CREATE TABLE public.vip_signup_promo_awards (
      user_id uuid PRIMARY KEY, chips_status text, chips_detail jsonb, diamonds_status text,
      stripe_invoice_id text, reversed_at timestamptz);
    CREATE TABLE public.sp_signup_welcome_back_awards (
      user_id uuid PRIMARY KEY, signed_up_at timestamptz NOT NULL, status text NOT NULL,
      amount numeric, union_id uuid, club_id uuid, op_id uuid, awarded_at timestamptz,
      last_error text);
    CREATE TABLE smarter_private.sp_real_humans (id uuid PRIMARY KEY, created_at timestamptz);
    CREATE TABLE public.financial_alerts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text,
      resolved boolean NOT NULL DEFAULT false, context jsonb);
    -- The receipt writer's two effects this law reads: the award and its alert.
    CREATE FUNCTION smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)
    RETURNS void LANGUAGE plpgsql AS $note$
    BEGIN
      UPDATE public.vip_signup_promo_awards a
         SET chips_status = CASE WHEN COALESCE((p_result ->> 'success')::boolean, false)
                                 THEN 'granted' ELSE p_result ->> 'status' END,
             chips_detail = p_result
       WHERE a.user_id = p_user_id AND a.chips_status <> 'granted';
      IF COALESCE((p_result ->> 'success')::boolean, false) THEN
        UPDATE public.financial_alerts f SET resolved = true
         WHERE f.source = 'vip_signup_promo_chips' AND NOT f.resolved
           AND f.context ->> 'user_id' = p_user_id::text;
      END IF;
    END $note$;
    CREATE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(p_stripe_invoice_id text)
    RETURNS void LANGUAGE sql AS $resolve$ SELECT $resolve$;
    ${oldFunction}

    -- Quincy8524 as he stood: refused, alerted, then paid by the owner by hand.
    INSERT INTO smarter_private.sp_real_humans VALUES ('${QUINCY}', now() - interval '2 days');
    INSERT INTO public.chip_ledger VALUES ('${OWNER_PAYMENT}', '${QUINCY}', 25, '${KINGS_CLUB}', 'posted');
    INSERT INTO public.vip_signup_promo_awards VALUES
      ('${QUINCY}', 'chip_dumping_disqualified',
       '{"amount": 0, "status": "chip_dumping_disqualified", "success": false}', 'granted', 'in_1Abc', NULL);
    INSERT INTO public.financial_alerts (source, context)
    VALUES ('vip_signup_promo_chips', jsonb_build_object('user_id', '${QUINCY}'));
    -- One multi-way pot: P1 lost promo chips and Quincy8524 was one of its winners.
    ${promoCase(P1, QUINCY, 0, 'evidence_only')}
    -- A proven heads-up case between two people, and one lost to a Horse.
    ${promoCase(P3, P4, 12.19, 'provable_heads_up_lower_bound')}
    ${promoCase(P2, H1, 21.75, 'provable_heads_up_lower_bound')}
    -- What the workers scan filed: Horse pairs, and one pair of two people.
    ${pair(H1, H2, 'CHIP_DUMP', 2500)}
    ${pair(P2, H2, 'CHIP_DUMP', 300)}
    ${pair(H1, H2, 'TIMING_CORRELATION', 40)}
    ${pair(P5, P2, 'CHIP_DUMP')}
    ${flag(H1, `{"detector":"chip_dump_pair_v3","counterparty_user_id":"${H2}"}`)}
    ${flag(P1, `Chip Dumping Review: Paired With ${H1}, Opened By ${P4} [review-queue:chip_dump:${H1}]`)}
    ${flag(P3, `{"detector":"chip_dump_pair_v3","counterparty_user_id":"${P4}"}`)}
  `);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('a routine promo record or a Horse pair is not chip dumping', () => {
  it('the body it replaces disqualified a winner of one multi-way pot', () => {
    expect(blocked(QUINCY)).toBe(true);
    expect(blocked(P1)).toBe(true);
  });

  it('the shipped migration installs, proofs included', () => {
    const r = run(NEW);
    expect(r.status, r.stderr).toBe(0);
  });

  it('a routine evidence-only record disqualifies nobody', () => {
    expect(blocked(QUINCY)).toBe(false);
    expect(blocked(P1)).toBe(false);
  });

  it('a proven heads-up case between two people still disqualifies both', () => {
    expect(blocked(P3)).toBe(true);
    expect(blocked(P4)).toBe(true);
    psql(`INSERT INTO public.ca_promo_integrity_releases
          SELECT c.id FROM public.ca_promo_integrity_cases c WHERE c.source_user_id = '${P3}';`);
    expect(blocked(P3)).toBe(false);
    expect(blocked(P4)).toBe(false);
  });

  it('a proven case lost to a Horse, and a CHIP_DUMP pair with a Horse, disqualify nobody', () => {
    psql(`DELETE FROM public.collusion_tracking WHERE player_a = '${P5}';`);
    expect(blocked(P2)).toBe(false);
  });

  it('an open CHIP_DUMP pair between two people still disqualifies both', () => {
    psql(pair(P5, P2, 'CHIP_DUMP'));
    expect(blocked(P5)).toBe(true);
    expect(blocked(P2)).toBe(true);
  });

  it('the open Horse rows it was asked to close are closed with the reason, not deleted', () => {
    expect(
      psql(`SELECT pattern_type, status, count(*), count(notes)
              FROM public.collusion_tracking GROUP BY 1, 2 ORDER BY 1, 2;`).split('\n')
    ).toEqual(['CHIP_DUMP|cleared|2800|2800', 'CHIP_DUMP|open|1|0', 'TIMING_CORRELATION|open|40|0']);
    expect(
      psql(`SELECT DISTINCT notes FROM public.collusion_tracking WHERE status = 'cleared';`)
    ).toContain('a pair that includes a Horse is never collusion or chip dumping');
  });

  it('the closer stops at its row cap and finishes what is left on the next call', () => {
    const close = (cap: number) =>
      psql(`SELECT smarter_private.collusion_close_horse_pairs(ARRAY['TIMING_CORRELATION'], ${cap}, 2000);`);
    expect(close(25)).toBe('25');
    expect(close(1000)).toBe('15');
    expect(close(1000)).toBe('0');
  });

  it('a pair that includes a Horse is not stored, and the rest of the statement is', () => {
    psql(`${pair(P1, H1, 'CHIP_DUMP')} ${pair(H1, P1, 'SOFT_PLAY')} ${pair(H1, H2, 'TIMING_CORRELATION')}
          INSERT INTO public.collusion_tracking
            (player_a, player_b, pattern_type, suspicion_score, window_start, window_end)
          VALUES ('${P3}', '${H2}', 'CHIP_DUMP', 90, now(), now()),
                 ('${P3}', '${P4}', 'SOFT_PLAY', 90, now(), now());`);
    expect(
      psql(`SELECT player_a, player_b, pattern_type FROM public.collusion_tracking
             WHERE status = 'open' ORDER BY pattern_type;`).split('\n')
    ).toEqual([`${P5}|${P2}|CHIP_DUMP`, `${P3}|${P4}|SOFT_PLAY`]);
  });

  it('a closed Horse row cannot be reopened and a stored pair cannot be given a Horse', () => {
    const reopen = run(`UPDATE public.collusion_tracking SET status = 'open'
                         WHERE id = (SELECT id FROM public.collusion_tracking
                                      WHERE status = 'cleared' LIMIT 1);`);
    expect(reopen.status).not.toBe(0);
    expect(reopen.stderr).toContain('a pair that includes a Horse is never collusion');
    const swap = run(`UPDATE public.collusion_tracking SET player_b = '${H1}'
                       WHERE player_a = '${P3}' AND status = 'open';`);
    expect(swap.status).not.toBe(0);
  });

  it('a collusion flag that names a Horse is dismissed, and a new one is not opened', () => {
    psql(`${flag(P2, `{"counterparty_user_id":"${H2}"}`)} ${flag(P2, `{"counterparty_user_id":"${P1}"}`)}`);
    expect(
      psql(`SELECT player_id, status FROM public.anti_cheat_flags ORDER BY player_id, status;`).split('\n')
    ).toEqual([`${P1}|dismissed`, `${P2}|open`, `${P3}|open`, `${H1}|dismissed`]);
  });

  it('the chips the owner paid by hand are on both receipts, and the alert is closed', () => {
    expect(
      psql(`SELECT chips_status, chips_detail ->> 'status', chips_detail ->> 'chip_ledger_id',
                   chips_detail -> 'refused_before' ->> 'status'
              FROM public.vip_signup_promo_awards WHERE user_id = '${QUINCY}';`)
    ).toBe(`granted|granted_by_owner|${OWNER_PAYMENT}|chip_dumping_disqualified`);
    expect(
      psql(`SELECT status, amount, op_id = md5('kingfish-signup-bonus:${QUINCY}')::uuid
              FROM public.sp_signup_welcome_back_awards WHERE user_id = '${QUINCY}';`)
    ).toBe('awarded|25|t');
    expect(psql(`SELECT resolved FROM public.financial_alerts;`)).toBe('t');
  });

  it('the receipts are written above the rule, so no retry sees an unpaid award under it', () => {
    const code = NEW.replace(/--[^\n]*/g, '');
    const receipts = code.indexOf('smarter_private.vip_signup_promo_note_chips(');
    const rule = code.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping('
    );
    expect(receipts).toBeGreaterThan(0);
    expect(receipts).toBeLessThan(rule);
  });
});

describe('the rule stays the proven-case rule in whichever migration defines it last', () => {
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const head = 'CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(';
  const latest = [...files].reverse().find((f) => readFileSync(join(MIGRATIONS, f), 'utf8').includes(head));

  it('reads only a proven, non-zero promo integrity case', () => {
    const text = readFileSync(join(MIGRATIONS, latest!), 'utf8');
    const at = text.lastIndexOf(head);
    const tag = /AS (\$\w*\$)/.exec(text.slice(at))![1];
    const open = text.indexOf(tag, at);
    const body = text.slice(at, text.indexOf(tag, open + tag.length)).replace(/--[^\n]*/g, '');
    const cases = body.slice(body.indexOf('public.ca_promo_integrity_cases'));
    expect(cases).toContain('c.amount > 0');
    expect(cases).toContain("c.evidence ->> 'attribution' = 'provable_heads_up_lower_bound'");
    expect(cases).toContain('public.ca_promo_integrity_releases');
    expect(cases).toContain('o.is_horse');
  });
});
