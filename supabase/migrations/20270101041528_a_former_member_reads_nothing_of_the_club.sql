-- 20270101041528_a_former_member_reads_nothing_of_the_club.sql
--
-- A FORMER MEMBER READS NOTHING OF THE CLUB (2026-12-31)
--
-- A player who leaves a club, or is removed, keeps his membership row for the
-- club's books: status suspended, role unchanged. Somebody waiting to be let in
-- has one as well. 23 policies on club tables asked only whether a row exists, so
-- 1,382 former members (25 of them agents) and 10 people still waiting could read
-- the club's diamond wallet, financial summary, shop, announcements, agent
-- credit and settlement periods. Every one now asks for a membership in force.
--
-- Three more answered any signed-in account about any club: Bad Beat Jackpot
-- winners, promotions and the published leaderboard prizes. And a credit
-- request, a union application or a union leave request could be filed in the
-- name of a club the writer is not in.
--
-- Policies only: no row, grant or function changes. The same rule for the tables
-- the poker engine writes is 20270101041532, which waits for its window.
--
-- Regression: tests/unit/aFormerMemberReadsNothingOfTheClub.pg.test.ts.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'club_financial_summary' AND qual LIKE '%status%')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

ALTER POLICY "Club members can view jackpots" ON public.bad_beat_jackpots
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = bad_beat_jackpots.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "read_own_bbj_daily_user" ON public.bbj_daily_user
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = bbj_daily_user.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = bbj_daily_user.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (lower(COALESCE(cm.role, ''::text)) = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text]))))) OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN unions u ON ((u.id = uc.union_id)))
  WHERE ((uc.club_id = bbj_daily_user.club_id) AND (u.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN union_admins ua ON ((ua.union_id = uc.union_id)))
  WHERE ((uc.club_id = bbj_daily_user.club_id) AND (ua.user_id = ( SELECT auth.uid() AS uid)))))));
ALTER POLICY "blacklists_delete" ON public.blacklists
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
ALTER POLICY "blacklists_insert" ON public.blacklists
  WITH CHECK (((banned_by = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text])))))));
ALTER POLICY "blacklists_select" ON public.blacklists
  USING (((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))) OR (EXISTS ( SELECT 1
   FROM agents a
  WHERE ((a.club_id = blacklists.club_id) AND (a.user_id = ( SELECT auth.uid() AS uid)) AND (a.status = 'active'::text))))));
ALTER POLICY "bomb_pot_award_units_read" ON public.bomb_pot_award_units
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM (tables t
     JOIN club_members cm ON ((cm.club_id = t.club_id)))
  WHERE ((t.id = bomb_pot_award_units.table_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])))))));
ALTER POLICY "Members can view announcements" ON public.club_announcements
  USING ((club_id IN ( SELECT club_members.club_id
   FROM club_members
  WHERE (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])))));
ALTER POLICY "Owners can manage announcements" ON public.club_announcements
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_announcements.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['admin'::text, 'co_owner'::text, 'owner'::text]))))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_announcements.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['admin'::text, 'co_owner'::text, 'owner'::text]))))));
ALTER POLICY "allow_read_audit" ON public.club_arena_audit_logs
  USING (((( SELECT auth.uid() AS uid) = user_id) OR (EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_arena_audit_logs.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
ALTER POLICY "club_arena_messages_visible_to_club" ON public.club_arena_messages
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = club_arena_messages.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))) OR is_admin()));
ALTER POLICY "Club members can view club diamond wallets" ON public.club_diamond_wallets
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_diamond_wallets.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "Club members can view financial summary" ON public.club_financial_summary
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_financial_summary.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "club_shop_items_select" ON public.club_shop_items
  USING ((EXISTS ( SELECT 1
   FROM club_members m
  WHERE ((m.club_id = club_shop_items.club_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(m.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "club_shop_purchases_select" ON public.club_shop_purchases
  USING (((buyer_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members m
  WHERE ((m.club_id = club_shop_purchases.club_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(m.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (m.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
ALTER POLICY "credit_assignments_read" ON public.credit_assignments
  USING ((EXISTS ( SELECT 1
   FROM agents a
  WHERE ((a.id = credit_assignments.agent_id) AND ((a.user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM clubs c
          WHERE ((c.id = a.club_id) AND ((c.owner_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
                   FROM club_members cm
                  WHERE ((cm.club_id = a.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))))))))))));
ALTER POLICY "credit_requests_select" ON public.credit_requests
  USING (((requester_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = credit_requests.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = credit_requests.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
ALTER POLICY "Club admins can view club hands" ON public.hand_histories
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE (((club_members.club_id)::text = hand_histories.club_id) AND ((club_members.user_id)::text = (( SELECT auth.uid() AS uid))::text) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text]))))));
ALTER POLICY "promo_dist_read" ON public.promo_distributions
  USING (((agent_user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = promo_distributions.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
ALTER POLICY "session_history_select_own" ON public.session_history
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM (tables t
     JOIN clubs c ON ((c.id = t.club_id)))
  WHERE ((t.id = session_history.table_id) AND ((c.owner_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM club_members cm
          WHERE ((cm.club_id = c.id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))))))));
ALTER POLICY "settlement_read" ON public.settlement_periods
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = settlement_periods.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'agent'::text]))))));
ALTER POLICY "table_sessions_select_own_or_staff" ON public.table_sessions
  USING (((player_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = table_sessions.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text])))))));
ALTER POLICY "templates_admin_access" ON public.table_templates
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = table_templates.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(club_members.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
ALTER POLICY "union_rakeback_log_union_select" ON public.union_rakeback_log
  USING ((fn_is_platform_admin() OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN club_members cm ON ((cm.club_id = uc.club_id)))
  WHERE ((uc.union_id = union_rakeback_log.union_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text])))))));

-- What a club's games paid, offer and award: its players', or its union's.
ALTER POLICY "bbj_winners_select" ON public.bbj_winners TO authenticated
  USING (club_id IS NULL OR public.fn_poker_can_read_games(( SELECT COALESCE(c.union_id, c.id) FROM public.clubs c WHERE c.id = bbj_winners.club_id)));
ALTER POLICY "promotions_view" ON public.promotions TO authenticated
  USING (EXISTS ( SELECT 1 FROM public.clubs c WHERE c.id = promotions.club_id AND c.is_public IS NOT FALSE)
         OR public.fn_poker_can_read_games(( SELECT COALESCE(c.union_id, c.id) FROM public.clubs c WHERE c.id = promotions.club_id)));
ALTER POLICY "Leaderboard Reward Programs Are Public After Publication" ON public.leaderboard_reward_program_versions
  USING (status = 'published'::text AND public.fn_can_read_club_leaderboard(club_id));

-- A request names the caller's own club. A credit request also tells its
-- approver, so both have to be in the club it names.
ALTER POLICY "credit_requests_insert_own" ON public.credit_requests
  WITH CHECK (requester_id = ( SELECT auth.uid())
    AND EXISTS ( SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = credit_requests.club_id AND cm.user_id = ( SELECT auth.uid())
         AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
    AND (approver_id IS NULL OR EXISTS ( SELECT 1 FROM public.clubs c WHERE c.id = credit_requests.club_id AND c.owner_id = credit_requests.approver_id)
      OR EXISTS ( SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = credit_requests.club_id AND cm.user_id = credit_requests.approver_id
         AND COALESCE(cm.status, 'active') IN ('active', 'approved'))));
ALTER POLICY "club_owner_can_apply" ON public.union_applications
  WITH CHECK (applicant_user_id = ( SELECT auth.uid()) AND EXISTS ( SELECT 1 FROM public.clubs c WHERE c.id = union_applications.club_id AND c.owner_id = ( SELECT auth.uid())));
ALTER POLICY "requester_insert_leave_request" ON public.union_leave_requests
  WITH CHECK (requester_user_id = ( SELECT auth.uid()) AND EXISTS ( SELECT 1 FROM public.clubs c WHERE c.id = union_leave_requests.club_id AND c.owner_id = ( SELECT auth.uid())));

DO $post$
DECLARE v text;
BEGIN
  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO v
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename IN ('bad_beat_jackpots', 'bbj_daily_user', 'blacklists', 'bomb_pot_award_units', 'club_announcements', 'club_arena_audit_logs', 'club_arena_messages', 'club_diamond_wallets', 'club_financial_summary', 'club_shop_items', 'club_shop_purchases', 'credit_assignments', 'credit_requests', 'hand_histories', 'promo_distributions', 'session_history', 'settlement_periods', 'table_sessions', 'table_templates', 'union_rakeback_log')
     AND COALESCE(p.qual, '') || COALESCE(p.with_check, '') LIKE '%club_members%'
     AND COALESCE(p.qual, '') || COALESCE(p.with_check, '') !~ '(cm|m|club_members)\.status';
  IF v IS NOT NULL THEN RAISE EXCEPTION 'still open to a former member: %', v; END IF;
END $post$;

COMMIT;
