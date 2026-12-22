-- THREE REFERRED PLAYERS GO UNDER THEIR REFERRERS (2026-12-22).
--
-- Three KINGS CLUB players were referred by an agent and placed under the club
-- owner, because the referrer never reached placement (fixed at the source in
-- World Hub #4514 and in 20261222073807). Those fixes move no existing member,
-- so the three are corrected here, once.
--
--   Mighty0521  -> plataoplomo007. Read from her account: club_join_path holds
--                  ?i=4D83858, plataoplomo007's invite code (signup 2026-12-08).
--   ARCHIKNOCK  -> elzevach. Read from the account: referral_player_number
--                  1022644, elzevach's number (signup 2026-12-15).
--   leigh2775   -> bubbaflex. Her account holds no referrer. The owner states
--                  bubbaflex referred her (2026-12-22); she signed up within a
--                  day of his invites.
--
-- Each is moved only if still exactly where the automatic join left them: a
-- player under the club owner, no inviter, never moved by staff, and the
-- referrer still an active agent. Anyone staff has since placed is left alone.
--
-- Money. No chips move (asserted). For leigh2775 and Mighty0521 the referral is
-- recorded, and the platform's own idempotent settlement
-- (on_referral_recorded_settles_referral -> fn_settle_signup_referral) pays the
-- standard 500 diamonds to the referrer and 100 to the new player, once.
-- ARCHIKNOCK's referral is not recorded here: the account's own signup record
-- settles it when the player finishes signup, as for everyone else. Rake earned
-- before today is not moved. Nothing is taken from anybody.
--
-- Probed on production in a rolled-back transaction 2026-12-22 16:35 UTC: three
-- moved, chips 25.00 / 24.50 / 0.00 before and after, both referrals completed.
--
-- @live-proof: SELECT NOT EXISTS (SELECT 1 FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id WHERE m.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND m.user_id IN ('0b764849-bd53-460c-80f3-1044da5190da', '868574cd-af18-4a78-962d-d2d85aba9f7c', '8f7a7582-3423-4a1a-b9f8-a335b6fe2f4b') AND m.role = 'player' AND m.agent_id = c.owner_id AND m.invited_by IS NULL AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o WHERE o.club_id = m.club_id AND o.created_at >= m.created_at AND m.user_id = ANY (o.member_user_ids)))
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $place$
DECLARE
  k constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_owner uuid;
  r record;
  v_before numeric;
  v_after numeric;
  v_moved integer;
BEGIN
  SELECT owner_id INTO v_owner FROM public.clubs WHERE id = k;

  FOR r IN
    SELECT v.player, v.referrer, v.record_referral, p.username AS player_name, a.username AS referrer_name,
           a.player_number AS referrer_number, u.created_at AS signed_up,
           COALESCE(p.phone_verified, false) AS verified,
           (SELECT l.code FROM public.club_invite_links l WHERE l.club_id = k AND l.inviter_id = a.id) AS code
      FROM (VALUES
        ('0b764849-bd53-460c-80f3-1044da5190da'::uuid, '5dc21a1c-a838-49a5-8d34-05c75d9fb918'::uuid, true),
        ('868574cd-af18-4a78-962d-d2d85aba9f7c'::uuid, 'f975e08f-63f9-471a-802a-1ca1011df4a2'::uuid, true),
        ('8f7a7582-3423-4a1a-b9f8-a335b6fe2f4b'::uuid, '3c13fd58-f130-4ebe-9c70-880da3541835'::uuid, false)
      ) v(player, referrer, record_referral)
      JOIN public.profiles p ON p.id = v.player
      JOIN public.profiles a ON a.id = v.referrer
      JOIN auth.users u ON u.id = v.player
  LOOP
    -- Still where the automatic join left them, or already corrected.
    IF NOT EXISTS (
      SELECT 1 FROM public.club_members m
       WHERE m.club_id = k AND m.user_id = r.player AND m.role = 'player'
         AND m.agent_id IN (v_owner, r.referrer)
         AND (m.invited_by IS NULL OR m.invited_by = r.referrer)
         AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o
                          WHERE o.club_id = k AND o.created_at >= m.created_at
                            AND r.player = ANY (o.member_user_ids))
    ) OR NOT EXISTS (
      SELECT 1 FROM public.agents g WHERE g.club_id = k AND g.user_id = r.referrer AND g.status = 'active'
    ) OR EXISTS (
      SELECT 1 FROM public.referrals x WHERE x.referee_id = r.player AND x.referrer_id <> r.referrer
    ) THEN
      RAISE NOTICE '% left as found: no longer where the automatic join placed them', r.player_name;
      CONTINUE;
    END IF;

    SELECT m.chip_balance + COALESCE(m.promo_balance, 0) INTO v_before
      FROM public.club_members m WHERE m.club_id = k AND m.user_id = r.player;

    IF r.record_referral THEN
      INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
      VALUES (r.referrer, r.player, r.referrer_number, 'pending')
      ON CONFLICT (referee_id) DO NOTHING;
    END IF;

    UPDATE public.club_members m
       SET agent_id = smarter_private.remember_club_referral(k, r.player, r.referrer, r.referrer),
           invited_by = COALESCE(m.invited_by, r.referrer),
           updated_at = now()
     WHERE m.club_id = k AND m.user_id = r.player;
    GET DIAGNOSTICS v_moved = ROW_COUNT;

    IF r.code IS NOT NULL THEN
      INSERT INTO public.club_invite_attributions
        (code, club_id, inviter_id, user_id, status, fresh_signup, first_clicked_at, claimed_at, joined_at, verified_at)
      SELECT r.code, k, r.referrer, r.player, 'joined', true, LEAST(r.signed_up, m.created_at),
             m.created_at, m.created_at, CASE WHEN r.verified THEN m.created_at END
        FROM public.club_members m WHERE m.club_id = k AND m.user_id = r.player
      ON CONFLICT (user_id, club_id) DO NOTHING;
    END IF;

    SELECT m.chip_balance + COALESCE(m.promo_balance, 0) INTO v_after
      FROM public.club_members m WHERE m.club_id = k AND m.user_id = r.player;

    IF v_moved <> 1 OR v_after IS DISTINCT FROM v_before OR NOT EXISTS (
      SELECT 1 FROM public.club_members m
       WHERE m.club_id = k AND m.user_id = r.player
         AND m.agent_id = r.referrer AND m.invited_by = r.referrer
    ) THEN
      RAISE EXCEPTION '% was not placed under % cleanly (moved %, chips % then %)',
        r.player_name, r.referrer_name, v_moved, v_before, v_after;
    END IF;
    RAISE NOTICE '% placed under %', r.player_name, r.referrer_name;
  END LOOP;
END $place$;

COMMIT;
