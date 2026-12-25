select md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) as kind_post,
       md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) as route_post,
       md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) as digest_post,
       public.fn_ca_owner_page_kind('ca-stall-watch', 'TournamentDayHeld', 'critical') as kind;
