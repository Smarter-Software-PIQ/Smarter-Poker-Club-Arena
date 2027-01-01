-- Runs after production's functions are loaded.
CREATE VIEW public.ca_listed_profiles WITH (security_invoker=true) AS
 SELECT id, username, display_name, alias, display_name_preference, use_real_name, arena_avatar_url,
        status, created_at, avatar_url, level, is_vip, vip_tier, vip_expires_at
   FROM public.profiles WHERE smarter_private.fn_ca_listed_player(id);
GRANT SELECT ON public.ca_listed_profiles TO authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid), public.fn_ca_listed_player(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_listed_player(uuid), public.fn_ca_listed_player(uuid)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ca_club_members_page(uuid,text,text,text,jsonb,integer),
  public.ca_club_members_summary(uuid), public.ca_club_live_seats(uuid),
  public.ca_club_member_detail(uuid,uuid,date,date), public.ca_club_member_upline_chain(uuid,uuid),
  public.ca_club_roster_rows(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ca_club_members_page(uuid,text,text,text,jsonb,integer),
  public.ca_club_members_summary(uuid), public.ca_club_live_seats(uuid),
  public.ca_club_member_detail(uuid,uuid,date,date), public.ca_club_member_upline_chain(uuid,uuid)
  TO authenticated, service_role;
