-- @install-window: daily-maintenance
-- @locks: public.lifetime_vip_diamond_lots
-- @live-proof: EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lifetime_vip_diamond_lots'::regclass AND conname = 'lifetime_vip_diamond_lots_expiry_is_90_utc_days' AND convalidated) AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lifetime_vip_diamond_lots'::regclass AND conname = 'lifetime_vip_diamond_lots_check1') AND md5(pg_get_functiondef('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'::regprocedure)) = '106bea2204a32e649f3ddf5d80df1720'
--
-- 20261211213200_vip_diamond_lot_expiry_is_computed_in_utc.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A LIFETIME VIP DIAMOND LOT EXPIRES 90 UTC DAYS AFTER IT IS ISSUED, IN EVERY
-- SESSION TIME ZONE (security review 2026-12-11).
--
-- WHAT WAS WRONG: lifetime_vip_diamond_lots_check1 required
-- expires_at = issued_at + '90 days'. timestamptz + interval is evaluated in
-- the session's TimeZone, and a day across a daylight-saving change is 23 or
-- 25 hours there, so the same row passed in a UTC session and failed in an
-- America/Chicago one (and the other way round). A lot issued in October
-- under UTC refused every later update (a Diamond spend, an expiry) from a
-- Chicago session, and grant_lifetime_vip_monthly_diamonds wrote the expiry
-- with the same session-dependent sum.
--
-- THE FIX: the rule and the writer both compute in UTC explicitly,
-- ((issued_at AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC',
-- which is immutable and equals the old sum in a UTC session. Production runs
-- UTC (read-only, 2026-12-11), so the rows valid there are exactly the rows
-- valid under the new rule: 3,193 rows, 0 that differ. VALIDATE below proves
-- it again on the installed rows before COMMIT; one that differed would abort
-- the file and change nothing.
--
-- One hole closed on the way: the old rule let an issued lot carry a NULL
-- expiry (NULL = x is not false, so the CHECK passed). The new rule says
-- expires_at IS NOT NULL outright. Production has none (0 of 3,193 rows,
-- 2,039 active and 1,154 exhausted, all with both stamps).
--
-- WHY THE DAILY WINDOW: ADD and DROP CONSTRAINT take ACCESS EXCLUSIVE on
-- lifetime_vip_diamond_lots, which the Diamond spend trigger
-- (allocate_lifetime_vip_diamond_spend) writes from the hand path
-- (CLAUDE.md section 2 rules 9 and 10).
--
-- WHAT A USER OR ROOM WILL NOTICE: nothing. No balance, lot or expiry moves.
-- Proof: scripts/dev/probe-vip-diamond-lot-expiry-is-utc-pg17.sh (red on the
-- old rule, green after this file).
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';

-- The exact rule and writer this file was written against (production,
-- read-only, 2026-12-11). Anything else refuses the whole file.
DO $preimage$
DECLARE v_def text; v_md5 text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.lifetime_vip_diamond_lots'::regclass
     AND conname = 'lifetime_vip_diamond_lots_check1';
  IF v_def IS DISTINCT FROM $d$CHECK ((((status = 'issuing'::text) AND (issued_at IS NULL) AND (expires_at IS NULL)) OR ((status <> 'issuing'::text) AND (issued_at IS NOT NULL) AND (expires_at = (issued_at + '90 days'::interval)))))$d$ THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_PREIMAGE: lifetime_vip_diamond_lots_check1 is %', COALESCE(v_def, 'missing');
  END IF;
  v_md5 := md5(pg_get_functiondef(to_regprocedure('public.grant_lifetime_vip_monthly_diamonds(uuid,date)')));
  IF v_md5 IS DISTINCT FROM '467a479424b3e381b542b0bf69f1cd19' THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_PREIMAGE: grant_lifetime_vip_monthly_diamonds md5 is %', COALESCE(v_md5, 'missing');
  END IF;
END
$preimage$;

-- 1. The rule, in UTC. Added NOT VALID, then validated against every row.
ALTER TABLE public.lifetime_vip_diamond_lots
  ADD CONSTRAINT lifetime_vip_diamond_lots_expiry_is_90_utc_days CHECK (
    (status = 'issuing' AND issued_at IS NULL AND expires_at IS NULL)
    OR (status <> 'issuing' AND issued_at IS NOT NULL AND expires_at IS NOT NULL
        AND expires_at = ((issued_at AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC')
  ) NOT VALID;
ALTER TABLE public.lifetime_vip_diamond_lots
  VALIDATE CONSTRAINT lifetime_vip_diamond_lots_expiry_is_90_utc_days;
ALTER TABLE public.lifetime_vip_diamond_lots
  DROP CONSTRAINT lifetime_vip_diamond_lots_check1;

-- 2. The writer, in UTC: one line of the installed body changes.
DO $writer$
DECLARE v_old text; v_new text;
BEGIN
  v_old := pg_get_functiondef(to_regprocedure('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'));
  IF (length(v_old) - length(replace(v_old, $o$expires_at = v_now + interval '90 days',$o$, ''))) <> length($o$expires_at = v_now + interval '90 days',$o$) THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_WRITER: the expiry line is not there exactly once';
  END IF;
  v_new := replace(v_old,
    $o$expires_at = v_now + interval '90 days',$o$,
    $n$expires_at = ((v_now AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC',$n$);
  EXECUTE v_new;
END
$writer$;
-- @probe-exempt: public.grant_lifetime_vip_monthly_diamonds reaching the changed line mints 2,000 Diamonds through fn_ca_mint, a money write the daily freeze refuses inside this file's install window; the one-line change is proven instead by scripts/dev/probe-vip-diamond-lot-expiry-is-utc-pg17.sh (Chicago, UTC and Auckland sessions) and by the post-image md5 below.

-- 3. What was installed.
DO $postimage$
DECLARE v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.lifetime_vip_diamond_lots'::regclass
                    AND conname = 'lifetime_vip_diamond_lots_expiry_is_90_utc_days'
                    AND convalidated) THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_POSTIMAGE: the UTC rule is not validated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'public.lifetime_vip_diamond_lots'::regclass
                AND conname = 'lifetime_vip_diamond_lots_check1') THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_POSTIMAGE: the session-time-zone rule is still there';
  END IF;
  v_md5 := md5(pg_get_functiondef('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'::regprocedure));
  IF v_md5 IS DISTINCT FROM '106bea2204a32e649f3ddf5d80df1720' THEN
    RAISE EXCEPTION 'VIP_LOT_EXPIRY_POSTIMAGE: grant_lifetime_vip_monthly_diamonds md5 is %', v_md5;
  END IF;
END
$postimage$;

COMMIT;
