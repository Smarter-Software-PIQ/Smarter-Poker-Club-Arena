-- The tables, and the row policies for signed-in players as production had them on December 31, 2026.
CREATE TABLE public.anti_cheat_events(id uuid, player_id uuid, club_id uuid, table_id uuid);
CREATE TABLE public.bad_beat_jackpots(id uuid, club_id uuid, name text);
CREATE TABLE public.bbj_contributions(id uuid, club_id uuid, table_id uuid);
CREATE TABLE public.bbj_daily_user(club_id uuid, user_id uuid);
CREATE TABLE public.bbj_winners(id uuid, club_id uuid, table_id uuid);
CREATE TABLE public.blacklists(id uuid, club_id uuid, union_id uuid, user_id uuid, banned_by uuid);
CREATE TABLE public.bomb_pot_award_units(id bigint, table_id uuid, user_id uuid);
CREATE TABLE public.cash_games(id uuid, club_id uuid, union_id uuid, name text, ruleset_snapshot jsonb);
CREATE TABLE public.club_announcements(id uuid, club_id uuid);
CREATE TABLE public.club_arena_audit_logs(id uuid, club_id uuid, table_id text, user_id uuid);
CREATE TABLE public.club_arena_messages(id uuid, club_id uuid, table_id text, user_id uuid);
CREATE TABLE public.club_diamond_wallets(id uuid, club_id uuid);
CREATE TABLE public.club_financial_summary(id uuid, club_id uuid);
CREATE TABLE public.club_shop_items(id uuid, club_id uuid, name text);
CREATE TABLE public.club_shop_purchases(id uuid, club_id uuid, buyer_id uuid);
CREATE TABLE public.credit_assignments(id uuid, agent_id uuid);
CREATE TABLE public.credit_requests(id uuid, requester_id uuid, approver_id uuid, club_id uuid, status text);
CREATE TABLE public.hand_histories(id text, table_id text, club_id text, user_id uuid);
CREATE TABLE public.leaderboard_reward_program_versions(id uuid, club_id uuid, status text);
CREATE TABLE public.promo_distributions(id uuid, club_id uuid, agent_user_id uuid);
CREATE TABLE public.promotions(id uuid, club_id uuid, name text, status text);
CREATE TABLE public.rake_records(id uuid, table_id uuid, club_id uuid);
CREATE TABLE public.session_history(id uuid, user_id uuid, table_id uuid);
CREATE TABLE public.settlement_periods(id uuid, club_id uuid, union_id uuid, status text);
CREATE TABLE public.seven_deuce_bounties(id uuid, table_id uuid, club_id uuid);
CREATE TABLE public.table_chat_mutes(id uuid, table_id uuid, user_id uuid);
CREATE TABLE public.table_sessions(id uuid, table_id uuid, player_id uuid, club_id uuid);
CREATE TABLE public.table_templates(id uuid, club_id uuid, name character varying);
CREATE TABLE public.table_waitlist(id uuid, table_id uuid, user_id uuid, status text);
CREATE TABLE public.tournament_schedules(id uuid, union_id uuid, club_id uuid, name text);
CREATE TABLE public.union_applications(id uuid, union_id uuid, club_id uuid, applicant_user_id uuid, status text);
CREATE TABLE public.union_clubs(id uuid, union_id uuid, club_id uuid);
CREATE TABLE public.union_leave_requests(id uuid, union_id uuid, club_id uuid, requester_user_id uuid, status text);
CREATE TABLE public.union_rakeback_log(id uuid, union_id uuid);
ALTER TABLE public.anti_cheat_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bad_beat_jackpots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bbj_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bbj_daily_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bbj_winners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blacklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bomb_pot_award_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_arena_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_arena_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_diamond_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_financial_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_shop_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.club_shop_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hand_histories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaderboard_reward_program_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_distributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rake_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlement_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seven_deuce_bounties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_chat_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tournament_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.union_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.union_clubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.union_leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.union_rakeback_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "anti_cheat_events_select_staff" ON public.anti_cheat_events AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = anti_cheat_events.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))));
CREATE POLICY "Club members can view jackpots" ON public.bad_beat_jackpots AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = bad_beat_jackpots.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "bbj_contributions_select_member" ON public.bbj_contributions AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = bbj_contributions.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "read_own_bbj_daily_user" ON public.bbj_daily_user AS PERMISSIVE FOR SELECT TO authenticated
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = bbj_daily_user.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = bbj_daily_user.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (lower(COALESCE(cm.role, ''::text)) = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text]))))) OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN unions u ON ((u.id = uc.union_id)))
  WHERE ((uc.club_id = bbj_daily_user.club_id) AND (u.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN union_admins ua ON ((ua.union_id = uc.union_id)))
  WHERE ((uc.club_id = bbj_daily_user.club_id) AND (ua.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "bbj_winners_select" ON public.bbj_winners AS PERMISSIVE FOR SELECT TO public
  USING (true);
CREATE POLICY "blacklists_delete" ON public.blacklists AS PERMISSIVE FOR DELETE TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
CREATE POLICY "blacklists_insert" ON public.blacklists AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (((banned_by = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text])))))));
CREATE POLICY "blacklists_select" ON public.blacklists AS PERMISSIVE FOR SELECT TO public
  USING (((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = blacklists.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))) OR (EXISTS ( SELECT 1
   FROM agents a
  WHERE ((a.club_id = blacklists.club_id) AND (a.user_id = ( SELECT auth.uid() AS uid)) AND (a.status = 'active'::text))))));
CREATE POLICY "bomb_pot_award_units_read" ON public.bomb_pot_award_units AS PERMISSIVE FOR SELECT TO authenticated
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM (tables t
     JOIN club_members cm ON ((cm.club_id = t.club_id)))
  WHERE ((t.id = bomb_pot_award_units.table_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "cash_games_read" ON public.cash_games AS PERMISSIVE FOR SELECT TO authenticated
  USING (((NOT COALESCE((((ruleset_snapshot -> 'options'::text) ->> 'is_private'::text))::boolean, false)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = cash_games.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = cash_games.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.status = ANY (ARRAY['active'::text, 'approved'::text])))))));
CREATE POLICY "Members can view announcements" ON public.club_announcements AS PERMISSIVE FOR SELECT TO public
  USING ((club_id IN ( SELECT club_members.club_id
   FROM club_members
  WHERE (club_members.user_id = ( SELECT auth.uid() AS uid)))));
CREATE POLICY "Owners can manage announcements" ON public.club_announcements AS PERMISSIVE FOR ALL TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_announcements.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (club_members.role = ANY (ARRAY['admin'::text, 'co_owner'::text, 'owner'::text]))))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_announcements.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (club_members.role = ANY (ARRAY['admin'::text, 'co_owner'::text, 'owner'::text]))))));
CREATE POLICY "allow_read_audit" ON public.club_arena_audit_logs AS PERMISSIVE FOR SELECT TO public
  USING (((( SELECT auth.uid() AS uid) = user_id) OR (EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_arena_audit_logs.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
CREATE POLICY "club_arena_messages_no_anonymous_read" ON public.club_arena_messages AS RESTRICTIVE FOR SELECT TO anon
  USING (false);
CREATE POLICY "club_arena_messages_visible_to_club" ON public.club_arena_messages AS PERMISSIVE FOR SELECT TO authenticated
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = club_arena_messages.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid))))) OR is_admin()));
CREATE POLICY "Club members can view club diamond wallets" ON public.club_diamond_wallets AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_diamond_wallets.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "Club members can view financial summary" ON public.club_financial_summary AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = club_financial_summary.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "club_shop_items_select" ON public.club_shop_items AS PERMISSIVE FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM club_members m
  WHERE ((m.club_id = club_shop_items.club_id) AND (m.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "club_shop_purchases_select" ON public.club_shop_purchases AS PERMISSIVE FOR SELECT TO authenticated
  USING (((buyer_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members m
  WHERE ((m.club_id = club_shop_purchases.club_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
CREATE POLICY "credit_assignments_read" ON public.credit_assignments AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM agents a
  WHERE ((a.id = credit_assignments.agent_id) AND ((a.user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM clubs c
          WHERE ((c.id = a.club_id) AND ((c.owner_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
                   FROM club_members cm
                  WHERE ((cm.club_id = a.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))))))))))));
CREATE POLICY "credit_requests_insert_own" ON public.credit_requests AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((requester_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "credit_requests_select" ON public.credit_requests AS PERMISSIVE FOR SELECT TO authenticated
  USING (((requester_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = credit_requests.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = credit_requests.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
CREATE POLICY "Club admins can view club hands" ON public.hand_histories AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE (((club_members.club_id)::text = hand_histories.club_id) AND ((club_members.user_id)::text = (( SELECT auth.uid() AS uid))::text) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text]))))));
CREATE POLICY "Leaderboard Reward Programs Are Public After Publication" ON public.leaderboard_reward_program_versions AS PERMISSIVE FOR SELECT TO authenticated
  USING ((status = 'published'::text));
CREATE POLICY "promo_dist_read" ON public.promo_distributions AS PERMISSIVE FOR SELECT TO public
  USING (((agent_user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = promo_distributions.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))));
CREATE POLICY "promotions_view" ON public.promotions AS PERMISSIVE FOR SELECT TO public
  USING (true);
CREATE POLICY "rake_records_read" ON public.rake_records AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = rake_records.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'agent'::text]))))));
CREATE POLICY "session_history_insert_own" ON public.session_history AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "session_history_select_own" ON public.session_history AS PERMISSIVE FOR SELECT TO authenticated
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM (tables t
     JOIN clubs c ON ((c.id = t.club_id)))
  WHERE ((t.id = session_history.table_id) AND ((c.owner_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM club_members cm
          WHERE ((cm.club_id = c.id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text])))))))))));
CREATE POLICY "settlement_read" ON public.settlement_periods AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = settlement_periods.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'agent'::text]))))));
CREATE POLICY "seven_deuce_bounties_select" ON public.seven_deuce_bounties AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = seven_deuce_bounties.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid))))));
CREATE POLICY "mutes_admin_manage" ON public.table_chat_mutes AS PERMISSIVE FOR ALL TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM (tables pt
     JOIN club_members cm ON (((cm.club_id = pt.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)))))
  WHERE ((pt.id = table_chat_mutes.table_id) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
CREATE POLICY "table_sessions_select_own_or_staff" ON public.table_sessions AS PERMISSIVE FOR SELECT TO public
  USING (((player_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = table_sessions.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text])))))));
CREATE POLICY "templates_admin_access" ON public.table_templates AS PERMISSIVE FOR ALL TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM club_members
  WHERE ((club_members.club_id = table_templates.club_id) AND (club_members.user_id = ( SELECT auth.uid() AS uid)) AND (club_members.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
CREATE POLICY "waitlist_admin_read" ON public.table_waitlist AS PERMISSIVE FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM (tables pt
     JOIN club_members cm ON (((cm.club_id = pt.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)))))
  WHERE ((pt.id = table_waitlist.table_id) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
CREATE POLICY "waitlist_public_queue_read" ON public.table_waitlist AS PERMISSIVE FOR SELECT TO authenticated
  USING ((status = ANY (ARRAY['waiting'::text, 'notified'::text])));
CREATE POLICY "waitlist_user_own_read" ON public.table_waitlist AS PERMISSIVE FOR SELECT TO authenticated
  USING ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "tsched_read" ON public.tournament_schedules AS PERMISSIVE FOR SELECT TO authenticated
  USING (true);
CREATE POLICY "club_owner_can_apply" ON public.union_applications AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((applicant_user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "club_owner_can_view_own_applications" ON public.union_applications AS PERMISSIVE FOR SELECT TO public
  USING (((applicant_user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM clubs
  WHERE ((clubs.id = union_applications.club_id) AND (clubs.owner_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "union_applications_applicant_update" ON public.union_applications AS PERMISSIVE FOR UPDATE TO public
  USING (((( SELECT auth.uid() AS uid) = applicant_user_id) OR (( SELECT auth.role() AS role) = 'service_role'::text)));
CREATE POLICY "union_clubs_read" ON public.union_clubs AS PERMISSIVE FOR SELECT TO public
  USING (((EXISTS ( SELECT 1
   FROM union_admins ua
  WHERE ((ua.union_id = union_clubs.union_id) AND (ua.user_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = union_clubs.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = union_clubs.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)))))));
CREATE POLICY "requester_insert_leave_request" ON public.union_leave_requests AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((requester_user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "requester_view_leave_requests" ON public.union_leave_requests AS PERMISSIVE FOR SELECT TO public
  USING ((requester_user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "union_leave_requests_owner_update" ON public.union_leave_requests AS PERMISSIVE FOR UPDATE TO public
  USING (((( SELECT auth.uid() AS uid) = requester_user_id) OR (( SELECT auth.role() AS role) = 'service_role'::text)));
CREATE POLICY "union_rakeback_log_union_select" ON public.union_rakeback_log AS PERMISSIVE FOR SELECT TO authenticated
  USING ((fn_is_platform_admin() OR (EXISTS ( SELECT 1
   FROM (union_clubs uc
     JOIN club_members cm ON ((cm.club_id = uc.club_id)))
  WHERE ((uc.union_id = union_rakeback_log.union_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'manager'::text])))))));
