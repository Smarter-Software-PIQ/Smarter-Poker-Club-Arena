REVOKE ALL ON TABLE public.club_invite_promo_offers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.club_invite_promo_offers TO service_role;