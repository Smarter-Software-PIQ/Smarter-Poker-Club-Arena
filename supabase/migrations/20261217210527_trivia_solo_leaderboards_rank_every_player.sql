DO $mig$
DECLARE
    v record; d text;
BEGIN
    FOR v IN SELECT * FROM (VALUES
        ('public.trivia_daily_leaderboard_v1(date, integer, integer, uuid)', 'ea96148d53cdc46f367700fab2247a5b', '15327ecd91ea1b59f853bb69def25ce5'),
        ('public.trivia_mode_leaderboard_v1(text, text, date, integer, integer, uuid)', '0312837666c4027da2492c8bfc57b8bb', '8a5f80c553c318ecdbdecbdf053c050e')) AS x(sig, was, want)
    LOOP
        d := pg_get_functiondef(v.sig::regprocedure);
        IF md5(d) IS DISTINCT FROM v.was THEN
            RAISE EXCEPTION 'pre-flight failed: % definition changed since this migration was written', v.sig;
        END IF;
        d := replace(d, E'          AND COALESCE(p.is_horse, false) = false\n', '');
        d := replace(d, $a$COALESCE(NULLIF(btrim(p.username), ''), NULLIF(btrim(p.display_name), ''),$a$,
                        $b$COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), ''),$b$);
        EXECUTE d;
        -- The installed body must equal the full definition in the repository file.
        IF md5(pg_get_functiondef(v.sig::regprocedure)) IS DISTINCT FROM v.want THEN
            RAISE EXCEPTION 'post-check failed: % differs from the reviewed file', v.sig;
        END IF;
    END LOOP;
END
$mig$;