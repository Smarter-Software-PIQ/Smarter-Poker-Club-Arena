-- A LATE INVITE CLAIM STILL RECORDS THE INVITE (2026-12-22).
--
-- J3TheGoat (a member, not an agent) reported that Ciara223 signed up from his
-- link and he "got nothing". Read from production: he was paid his 500
-- diamonds and sent the join notice, and she was placed under his agent. What
-- was missing is the invite record (club_invite_attributions) that his invite
-- count reads, and club_members.invited_by.
--
-- Cause. For an email signup the referral is on record at the signup instant
-- and the automatic KINGS CLUB join runs half a second later, placing the
-- player from it. fn_club_invite_claim arrives after that. It recorded a late
-- invite only for a member still sitting under the club owner
-- (fn_club_new_member_is_unplaced). A player the join had already placed under
-- a non-owner agent was answered already_member and nothing was written. Nine
-- members since 2026-10-16 are in that state.
--
-- Fix. The claim also treats as late a member whose automatic placement
-- receipt names this same inviter and whose invite was never recorded. It then
-- records the invite and runs the existing redeem, which keeps the agent and
-- sets invited_by. Nothing is paid here and nobody changes agent, except that
-- a refused self referral (same device) now loses the placement it named, the
-- rule every other door already applies.
--
-- The nine existing members cannot claim again, so their invite is recorded
-- once below from what is already on record: the invite code saved on their
-- account, the referral naming that same inviter, and their membership.
-- Proven in a rolled-back probe on production 2026-12-22: nine recorded, chips
-- 1,109.60 before and after, no notification, no ledger or diamond row.
--
-- @live-proof: SELECT pg_get_functiondef('public.fn_club_invite_claim(text,text,timestamptz)'::regprocedure) LIKE '%rp.referrer_id = v_link.inviter_id%'
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_club_invite_claim(text,text,timestamptz)'::regprocedure)
     IS DISTINCT FROM 'bc252891d0eebdc5e929ac83a2049c2c' THEN
    RAISE EXCEPTION 'fn_club_invite_claim changed since this was written; re-read it first';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_club_invite_claim(p_code text, p_device_id text DEFAULT NULL::text, p_first_clicked_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_code     text := upper(btrim(COALESCE(p_code, '')));
  v_device   text := NULLIF(left(btrim(COALESCE(p_device_id, '')), 128), '');
  v_clicked  timestamptz := LEAST(COALESCE(p_first_clicked_at, now()), now());
  v_link     record;
  v_club     record;
  v_me       record;
  v_existing record;
  v_member   text;
  v_fresh    boolean := false;
  v_status   text := 'signed_up';
  v_reason   text;
  v_exempt   boolean;
  v_inserted uuid;
  v_late     boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;

  IF v_code !~ '^[A-HJ-NP-Z2-9]{7}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT * INTO v_link FROM public.club_invite_links WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT id, club_id, slug, name, lifecycle_status INTO v_club FROM public.clubs WHERE id = v_link.club_id;
  IF NOT FOUND OR COALESCE(v_club.lifecycle_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_unavailable', 'error', 'That Club Is No Longer Available.');
  END IF;

  -- The first click is client-reported: it can never predate the link itself.
  v_clicked := GREATEST(v_clicked, v_link.created_at);

  -- Attribution lasts 30 days from the first click.
  IF v_clicked < now() - interval '30 days' THEN
    RETURN jsonb_build_object('success', false, 'code', 'expired', 'error', 'That Invite Has Expired.');
  END IF;

  IF v_link.inviter_id = v_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'self_referral', 'error', 'You Cannot Invite Yourself.',
                              'club', jsonb_build_object('id', v_club.id, 'slug', v_club.slug, 'name', v_club.name));
  END IF;

  -- The join holds this same lock, so one of the two always sees the other.
  PERFORM 1 FROM public.profiles WHERE id=v_uid FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(v_uid);

  SELECT status INTO v_member FROM public.club_members WHERE club_id = v_link.club_id AND user_id = v_uid;

  -- The player opened this link, and another door made them a member before
  -- the claim arrived: the invite still decides the upline. Not a member who
  -- opened the link after joining, and not one somebody else referred first.
  -- 2026-12-22: also a member the join already placed FROM THIS INVITER's
  -- recorded referral (the automatic placement receipt names them) and whose
  -- invite was never recorded. Until then such a claim answered
  -- already_member and wrote nothing, so the inviter's invite count never
  -- included a player who signed up from their link.
  v_late := v_member IS NOT NULL
    AND (public.fn_club_new_member_is_unplaced(v_link.club_id, v_uid)
         OR EXISTS (SELECT 1 FROM public.club_members cm
                      JOIN smarter_private.club_referral_placements rp
                        ON rp.club_id = cm.club_id AND rp.user_id = cm.user_id
                       AND rp.member_created_at = cm.created_at AND rp.agent_id = cm.agent_id
                     WHERE cm.club_id = v_link.club_id AND cm.user_id = v_uid
                       AND cm.invited_by IS NULL
                       AND rp.referrer_id = v_link.inviter_id))
    AND v_clicked <= (SELECT cm.created_at + interval '5 minutes' FROM public.club_members cm
                       WHERE cm.club_id = v_link.club_id AND cm.user_id = v_uid)
    AND NOT EXISTS (SELECT 1 FROM public.referrals r
                     WHERE r.referee_id = v_uid AND r.referrer_id <> v_link.inviter_id);

  IF v_member IN ('active', 'approved', 'automatic') AND NOT v_late THEN
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', 'already_member',
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', '/hub/club-arena/clubs/' || COALESCE(v_club.slug, v_club.id::text));
  END IF;

  -- First link wins, per club, for 30 days. An attribution that never reached
  -- the join inside its window has lapsed and gives way to the new link.
  DELETE FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id
     AND status IN ('signed_up', 'verified')
     AND claimed_at <= now() - interval '30 days';
  SELECT * INTO v_existing FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id;
  IF FOUND THEN
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  SELECT id, COALESCE(NULLIF(btrim(alias), ''), username) AS username, created_at, phone_verified, referred_by INTO v_me FROM public.profiles WHERE id = v_uid;

  -- A FRESH signup is an account created after the link was first opened
  -- (an hour of slack for clock skew). Only a fresh signup earns the inviter
  -- platform referral credit; an existing account joining through a link is
  -- still placed in the inviter's downline when it joins.
  v_fresh := v_me.created_at IS NOT NULL
         AND v_me.created_at >= v_clicked - interval '1 hour'
         AND v_me.created_at >= v_link.created_at;

  v_exempt := public.fn_club_invite_is_exempt(v_uid) OR public.fn_club_invite_is_exempt(v_link.inviter_id);
  IF NOT v_exempt AND v_device IS NOT NULL AND v_device = v_link.inviter_device_id THEN
    v_status := 'blocked';
    v_reason := 'same_device';
  END IF;

  INSERT INTO public.club_invite_attributions
    (code, club_id, inviter_id, user_id, status, block_reason, fresh_signup, first_clicked_at, device_id)
  VALUES
    (v_code, v_link.club_id, v_link.inviter_id, v_uid, v_status, v_reason, v_fresh, v_clicked, v_device)
  ON CONFLICT (user_id, club_id) DO NOTHING
  RETURNING id INTO v_inserted;

  -- A concurrent claim won the row: answer with ITS attribution and credit
  -- nobody from this call, so attribution and referral can never split.
  IF v_inserted IS NULL THEN
    SELECT * INTO v_existing FROM public.club_invite_attributions
     WHERE user_id = v_uid AND club_id = v_link.club_id;
    PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  IF v_status <> 'blocked' AND v_fresh THEN
    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_link.inviter_id, v_uid,
            COALESCE((SELECT player_number FROM public.profiles WHERE id = v_link.inviter_id), v_code),
            'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_link.inviter_id
     WHERE id = v_uid AND referred_by IS NULL
       AND EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = v_uid AND r.referrer_id = v_link.inviter_id);
  END IF;

  -- Already verified (an existing account, or verification raced the claim).
  IF v_status <> 'blocked' AND v_me.phone_verified IS TRUE THEN
    PERFORM public.fn_club_invite_mark_verified(v_uid);
  END IF;

  IF v_late THEN
    PERFORM public.fn_redeem_club_invite_code(v_link.club_id, v_uid, v_link.inviter_id::text);
    -- A refused self referral places nobody under the inviter it names, also
    -- when the join had already placed them from that inviter's referral.
    IF v_status = 'blocked' THEN
      PERFORM smarter_private.remove_blocked_invite_placement(v_link.club_id, v_uid, v_link.inviter_id);
    END IF;
  END IF;

  SELECT status INTO v_status FROM public.club_invite_attributions WHERE user_id = v_uid AND club_id = v_link.club_id;

  -- The claim may arrive after automatic membership. A completed attribution
  -- alone does not prove that its joined notification was ever recorded.
  PERFORM public.fn_club_invite_emit_joined(v_link.club_id,v_uid);

  RETURN jsonb_build_object(
    'success', true,
    'status', v_status,
    'fresh_signup', v_fresh,
    'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
    'join_path', public.fn_club_invite_join_path(v_link.club_id, v_link.inviter_id, v_code)
  );
END $function$;
REVOKE ALL ON FUNCTION public.fn_club_invite_claim(text,text,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_claim(text,text,timestamptz) TO authenticated, service_role;

-- Runs the changed test for a real settled member opening another member's
-- link: it must answer already_member and record nothing. Always undone.
-- @probe-for: public.fn_club_invite_claim
DO $probe$
DECLARE v_user uuid; v_code text; v_answer jsonb;
BEGIN
  SELECT m.user_id, l.code INTO v_user, v_code
    FROM public.club_invite_links l
    JOIN public.club_members m ON m.club_id = l.club_id AND m.user_id <> l.inviter_id
     AND m.status = 'active' AND m.invited_by IS NOT NULL
     AND m.created_at < now() - interval '30 days'
   WHERE l.code ~ '^[A-HJ-NP-Z2-9]{7}$'
     AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                      WHERE a.user_id = m.user_id AND a.club_id = m.club_id)
   ORDER BY m.created_at LIMIT 1;
  IF v_user IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    v_answer := public.fn_club_invite_claim(v_code, NULL, now());
    IF v_answer ->> 'status' IS DISTINCT FROM 'already_member' THEN
      RAISE EXCEPTION 'a settled member was answered: %', v_answer;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Record the invites the old claim dropped. Moves no chips: asserted.
DO $record$
DECLARE v_before numeric; v_after numeric; v_left integer;
BEGIN
  CREATE TEMP TABLE ca_dropped_invites ON COMMIT DROP AS
  SELECT u.id AS user_id, l.inviter_id, l.club_id, l.code, m.created_at AS joined,
         COALESCE(p.phone_verified, false) AS verified, u.created_at AS signed_up
    FROM auth.users u
    JOIN public.club_invite_links l ON l.code = upper(btrim(u.raw_user_meta_data ->> 'club_invite_code'))
    JOIN public.club_members m ON m.user_id = u.id AND m.club_id = l.club_id AND m.invited_by IS NULL
    JOIN public.referrals r ON r.referee_id = u.id AND r.referrer_id = l.inviter_id
    JOIN public.profiles p ON p.id = u.id
   WHERE l.inviter_id <> u.id
     AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                      WHERE a.user_id = u.id AND a.club_id = l.club_id)
     AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o
                      WHERE o.club_id = l.club_id AND u.id = ANY (o.member_user_ids));

  SELECT COALESCE(sum(m.chip_balance + COALESCE(m.promo_balance, 0)), 0) INTO v_before
    FROM public.club_members m JOIN ca_dropped_invites d ON d.user_id = m.user_id;

  INSERT INTO public.club_invite_attributions
    (code, club_id, inviter_id, user_id, status, fresh_signup, first_clicked_at, claimed_at, joined_at, verified_at)
  SELECT d.code, d.club_id, d.inviter_id, d.user_id, 'joined', true, LEAST(d.signed_up, d.joined),
         d.joined, d.joined, CASE WHEN d.verified THEN d.joined END
    FROM ca_dropped_invites d
  ON CONFLICT (user_id, club_id) DO NOTHING;

  UPDATE public.club_members m SET invited_by = d.inviter_id
    FROM ca_dropped_invites d
   WHERE m.club_id = d.club_id AND m.user_id = d.user_id AND m.invited_by IS NULL;

  SELECT COALESCE(sum(m.chip_balance + COALESCE(m.promo_balance, 0)), 0) INTO v_after
    FROM public.club_members m JOIN ca_dropped_invites d ON d.user_id = m.user_id;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'recording an invite moved chips: % then %', v_before, v_after;
  END IF;

  SELECT count(*) INTO v_left FROM ca_dropped_invites d
   WHERE NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a
                      WHERE a.user_id = d.user_id AND a.club_id = d.club_id AND a.inviter_id = d.inviter_id);
  IF v_left > 0 THEN
    RAISE EXCEPTION '% dropped invite(s) were not recorded', v_left;
  END IF;
END $record$;

COMMIT;
