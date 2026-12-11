-- 20261211142136_an_ssd_watch_episode_is_proved_by_its_exact_row
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 14:21:36 UTC.
--
-- AN SSD WATCH EPISODE IS PROVED BY ITS EXACT ROW (2026-12-11)
--
-- WHAT WAS WRONG, READ FROM ROWS (production, 2026-12-11)
--
-- A resolve that reaches a STALE incident moves it to verifying only through
-- smarter_private.reliability_proved_source_resolution, an allowlist of
-- sources. mac-studio.ssd-watch is not on it. Incident d7a9fe27
-- (Ssd2LowFreeSpace, opened 2026-12-07) sat stale_unverified with closure basis
-- resolve_signal_missing: the watcher of that time appended a separate
-- ':resolved' row instead of ending the original. On 2026-12-11 the watcher
-- (#13075/#13099) ended the original row 454582 in place after re-measuring the
-- volume (730 GiB free), and reliability_transition still refused
-- stale_unverified -> verifying: "stale incident has no proved same-episode owner
-- source resolution". The incident had to be closed by hand. Incident 126cb728
-- (SsdVolumeUnusable) would have met the same wall had it aged stale.
--
-- WHY A MEASURED RECOVERY IS ENOUGH HERE
--
-- verifying is not "fixed": it is a proved same-episode resolution, after which
-- the controller still needs 30 quiet minutes before recovered, and closing is
-- separate. The proof already accepts a producer's own re-measurement of the
-- condition it named (ca-stall-watch, 20261118164804: the table is closed or
-- dealing again). ssd-watch's exact-row recovery is that: it re-probes the same
-- volume, requires a measured usable reading (or measured free space above the
-- floor), and ends exactly the original row under a row lock after checking
-- source, event key, alert name, volume and the original since (ssd-watch.py
-- sql_for). A recovery recorded any other way (an appended :resolved row, age,
-- silence) does not count. A member whose original row carries a verified fix
-- (fn_sp_original_alert_proof verified) counts too.
--
-- THE FIX
--
-- 1. The proof gains a mac-studio.ssd-watch branch: at least one member fired
--    since the incident opened, and every such member is resolved, names an
--    exact original row (episode row:<id>) of this source and alert whose
--    member key is that row's own key, and that row is resolved either with a
--    verified proof or by ssd-watch's exact-row measured recovery no earlier
--    than the member's last firing. Pinned substitution at the tail of the
--    existing branches; the result must still carry the stall-watch and
--    financial-alerts branches.
-- 2. Stale SSD incidents already holding such proof go to verifying through
--    reliability_transition, which re-checks the proof. None exist at writing
--    (d7a9fe27 was closed by hand); the block stays for any that age stale
--    before install.
--
-- No money moves. No alert, incident or member row is written except through
-- reliability_transition.
--
-- @live-proof: position('mac-studio.ssd-watch' in pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_incidents i WHERE i.status = 'stale_unverified' AND i.source = 'mac-studio.ssd-watch' AND smarter_private.reliability_proved_source_resolution(i.id))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- The pinned-text substitution (the form 20261118164804 uses). Already the
-- postimage (applied before merge, or a re-run): a no-op, never a refusal.
CREATE FUNCTION pg_temp.lane_a_subst(p_sig text, p_before text, p_after text,
                                     p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text; v_new text; v_n integer; i integer;
  v_acl text; v_owner text; v_secdef boolean; v_cfg text[];
BEGIN
  v_def := pg_get_functiondef(p_sig::regprocedure);
  IF md5(v_def) = p_after THEN
    RAISE NOTICE '%: already the postimage, nothing to do', p_sig;
    RETURN;
  END IF;
  IF md5(v_def) <> p_before THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', p_sig, md5(v_def);
  END IF;
  IF array_length(p_old, 1) IS DISTINCT FROM array_length(p_new, 1) THEN
    RAISE EXCEPTION '%: anchors and replacements do not pair', p_sig;
  END IF;
  v_new := v_def;
  FOR i IN 1 .. array_length(p_old, 1) LOOP
    v_n := (length(v_new) - length(replace(v_new, p_old[i], ''))) / length(p_old[i]);
    IF v_n <> 1 THEN
      RAISE EXCEPTION '%: anchor % occurs % times, expected exactly 1', p_sig, i, v_n;
    END IF;
    v_new := replace(v_new, p_old[i], p_new[i]);
  END LOOP;
  IF md5(v_new) <> p_after THEN
    RAISE EXCEPTION '%: substituted text is not the derived postimage (md5 %)', p_sig, md5(v_new);
  END IF;
  SELECT p.proacl::text, pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_acl, v_owner, v_secdef, v_cfg
    FROM pg_proc p WHERE p.oid = p_sig::regprocedure;
  EXECUTE v_new;
  IF md5(pg_get_functiondef(p_sig::regprocedure)) <> p_after THEN
    RAISE EXCEPTION '%: the replaced function does not read back as the postimage', p_sig;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = p_sig::regprocedure
                    AND p.proacl::text IS NOT DISTINCT FROM v_acl
                    AND pg_get_userbyid(p.proowner) = v_owner
                    AND p.prosecdef = v_secdef
                    AND p.proconfig IS NOT DISTINCT FROM v_cfg) THEN
    RAISE EXCEPTION '%: owner, security, settings or grants moved', p_sig;
  END IF;
END $h$;

SELECT pg_temp.lane_a_subst(
  'smarter_private.reliability_proved_source_resolution(uuid)',
  'fcc8479080bf3c772397d9a96a60b233', '8205d2a0fbc6dd5151368a30d462229c',
  ARRAY[$o1$                   AND (fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%')))))))));
$o1$],
  ARRAY[$n1$                   AND (fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%')))))))
       -- AN SSD WATCH EPISODE (20261211142136): proved by the exact original row,
       -- ended in place by ssd-watch's measured recovery or carrying a verified fix.
       OR (i.source='mac-studio.ssd-watch'
         AND i.alertname IN ('SsdVolumeUnusable','Ssd2LowFreeSpace')
         AND EXISTS (
           SELECT 1 FROM smarter_private.reliability_alert_members m
           WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at)
         AND NOT EXISTS (
           SELECT 1 FROM smarter_private.reliability_alert_members m
           WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at
             AND NOT (
               m.status='resolved'
               AND m.episode ~ '^row:[0-9]+$'
               AND EXISTS (
                 SELECT 1 FROM public.operational_alert_events e
                 WHERE e.id=substr(m.episode,5)::bigint
                   AND e.source='mac-studio.ssd-watch' AND e.alertname=i.alertname
                   AND e.status='resolved'
                   AND m.member_key=e.source||':'||e.event_key
                   AND ((public.fn_sp_original_alert_proof(e.id)->>'verified')::boolean IS TRUE
                     OR (e.payload->>'resolution'='ssd-watch measured this condition clear'
                         AND pg_input_is_valid(e.payload->>'resolved_at','timestamptz')
                         AND (e.payload->>'resolved_at')::timestamptz>=m.last_firing_at))))))));
$n1$]);

-- The existing branches survive the substitution (law: a stalled table's late
-- resolution is proved by re-measuring; financial alerts by verified rows).
DO $branches_kept$
DECLARE v_def text := pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure);
BEGIN
  IF position($k$'ca-stall-watch'$k$ in v_def) = 0
     OR position($k$e.alertname='TableStoppedDealing'$k$ in v_def) = 0
     OR position($k$i.source='financial-alerts'$k$ in v_def) = 0
     OR position($k$i.source='mac-studio.ssd-watch'$k$ in v_def) = 0 THEN
    RAISE EXCEPTION 'the proof lost a branch it must keep';
  END IF;
END $branches_kept$;

-- Run the replaced proof once before COMMIT: a real SSD incident (126cb728,
-- six exact-row members) and an id that names no incident.
-- @probe-for: smarter_private.reliability_proved_source_resolution
DO $probe$
BEGIN
  PERFORM smarter_private.reliability_proved_source_resolution('126cb728-ba0b-4124-9e8c-13e786e49e0c'::uuid);
  PERFORM smarter_private.reliability_proved_source_resolution('00000000-0000-4000-8000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 2. Admit the resolutions intake already received, under the same proof.
DO $received_ssd_resolutions$
DECLARE r record;
BEGIN
 FOR r IN SELECT i.id FROM smarter_private.reliability_incidents i
   WHERE i.status = 'stale_unverified' AND i.source = 'mac-studio.ssd-watch'
     AND smarter_private.reliability_proved_source_resolution(i.id)
 LOOP
   PERFORM smarter_private.reliability_transition(r.id, 'verifying',
     'ssd-watch exact-row resolution proved after stale_unverified',
     jsonb_build_object('kind', 'stale_verified_reconciled', 'migration', '20261211142136'));
 END LOOP;
END $received_ssd_resolutions$;

COMMIT;
