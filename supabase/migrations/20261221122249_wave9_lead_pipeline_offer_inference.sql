-- Wave 9: Infer offer_type in fn_lead_pipeline_7d_summary from club_invite_ad_offer_map
-- and active ad_name patterns (matching src/lib/acquisition/kingsClubAdOffers.mjs)
-- when historical meta_lead_ads_intake rows had offer_type IS NULL.
-- Pure function replacement (zero table locks).

CREATE OR REPLACE FUNCTION public.fn_lead_pipeline_7d_summary(
    p_window_days integer DEFAULT 7
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, smarter_private, pg_temp
AS $$
DECLARE
    v_days integer := GREATEST(1, LEAST(COALESCE(p_window_days, 7), 30));
    v_cut timestamptz := now() - make_interval(days => v_days);
    v_cut24h timestamptz := now() - interval '24 hours';
    v_result jsonb;
BEGIN
    WITH combined AS (
        SELECT
            m.leadgen_id,
            m.created_at,
            (m.welcome_email_sent_at IS NOT NULL OR lc.welcome_email_sent_at IS NOT NULL) AS welcome_sent,
            (m.followup_24h_email_id IS NOT NULL OR lc.followup_24h_sent_at IS NOT NULL) AS f24h_covered,
            (m.followup_72h_email_id IS NOT NULL OR lc.followup_72h_sent_at IS NOT NULL) AS f72h_covered,
            (lc.followup_24h_sent_at IS NOT NULL) AS watcher_f24h,
            (lc.followup_72h_sent_at IS NOT NULL) AS watcher_f72h,
            (lc.bounced_at IS NOT NULL) AS bounced,
            (lc.replied_at IS NOT NULL) AS replied,
            (m.matched_user_id IS NOT NULL OR lc.matched_user_id IS NOT NULL) AS matched,
            (m.followups_cancelled_at IS NOT NULL) AS followups_cancelled,
            (m.encrypted_prefill IS NOT NULL) AS with_prefill,
            COALESCE(
                NULLIF(trim(m.offer_type), ''),
                NULLIF(trim(aom.offer_type), ''),
                CASE
                    WHEN COALESCE(NULLIF(trim(m.ad_name), ''), NULLIF(trim(lc.ad_name), ''), '') ~* '(\m35k?\M|\mnightly\s*35\M|\mfree\s*ticket\M|\mtournament\s*ticket\M|\mticket\s*35\M)'
                     AND NOT (COALESCE(NULLIF(trim(m.ad_name), ''), NULLIF(trim(lc.ad_name), ''), '') ~* '(\mbankroll(\s*builder|\s*ad)?\M|\m25\s*(free\s*)?chips?\M|\mchips?\s*25\M)')
                    THEN 'ticket35'
                    WHEN COALESCE(NULLIF(trim(m.ad_name), ''), NULLIF(trim(lc.ad_name), ''), '') ~* '(\mbankroll(\s*builder|\s*ad)?\M|\m25\s*(free\s*)?chips?\M|\mchips?\s*25\M)'
                     AND NOT (COALESCE(NULLIF(trim(m.ad_name), ''), NULLIF(trim(lc.ad_name), ''), '') ~* '(\m35k?\M|\mnightly\s*35\M|\mfree\s*ticket\M|\mtournament\s*ticket\M|\mticket\s*35\M)')
                    THEN 'chips25'
                    ELSE 'unspecified'
                END
            ) AS offer_type
        FROM public.meta_lead_ads_intake m
        LEFT JOIN smarter_private.lead_contacts lc ON lc.meta_lead_id = m.leadgen_id
        LEFT JOIN public.club_invite_ad_offer_map aom ON aom.ad_or_campaign_id = m.ad_id
        WHERE m.created_at >= v_cut
    ),
    agg AS (
        SELECT
            count(*)::int AS total,
            count(*) FILTER (WHERE welcome_sent)::int AS welcome_sent,
            count(*) FILTER (WHERE f24h_covered)::int AS f24h_covered,
            count(*) FILTER (WHERE f72h_covered)::int AS f72h_covered,
            count(*) FILTER (WHERE watcher_f24h)::int AS watcher_f24h,
            count(*) FILTER (WHERE watcher_f72h)::int AS watcher_f72h,
            count(*) FILTER (WHERE bounced)::int AS bounced,
            count(*) FILTER (WHERE replied)::int AS replied,
            count(*) FILTER (WHERE matched)::int AS matched,
            count(*) FILTER (WHERE followups_cancelled)::int AS followups_cancelled,
            count(*) FILTER (WHERE with_prefill)::int AS with_prefill,
            count(*) FILTER (WHERE NOT matched AND created_at <= v_cut24h)::int AS unmatched_over_24h,
            count(*) FILTER (WHERE NOT matched AND created_at <= v_cut24h AND NOT f24h_covered)::int AS unmatched_missing_24h
        FROM combined
    ),
    offers AS (
        SELECT COALESCE(
            jsonb_agg(
                jsonb_build_object('offerType', offer_type, 'count', cnt)
                ORDER BY cnt DESC, offer_type ASC
            ),
            '[]'::jsonb
        ) AS by_offer
        FROM (
            SELECT offer_type, count(*)::int AS cnt
            FROM combined
            GROUP BY offer_type
        ) s
    )
    SELECT jsonb_build_object(
        'windowDays', v_days,
        'total', agg.total,
        'welcomeSent', agg.welcome_sent,
        'followup24hScheduled', agg.f24h_covered,
        'followup72hScheduled', agg.f72h_covered,
        'watcherFollowup24hSent', agg.watcher_f24h,
        'watcherFollowup72hSent', agg.watcher_f72h,
        'bounced', agg.bounced,
        'replied', agg.replied,
        'matchedSignups', agg.matched,
        'followupsCancelled', agg.followups_cancelled,
        'withPrefill', agg.with_prefill,
        'unmatchedOver24h', agg.unmatched_over_24h,
        'unmatchedMissing24hFollowup', agg.unmatched_missing_24h,
        'welcomeRatePct', CASE WHEN agg.total > 0 THEN round((agg.welcome_sent::numeric / agg.total) * 100)::int ELSE NULL END,
        'matchRatePct', CASE WHEN agg.total > 0 THEN round((agg.matched::numeric / agg.total) * 100)::int ELSE NULL END,
        'followupScheduleRatePct', CASE WHEN agg.total > 0 THEN round((agg.f24h_covered::numeric / agg.total) * 100)::int ELSE NULL END,
        'byOffer', offers.by_offer
    )
    INTO v_result
    FROM agg, offers;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_lead_pipeline_7d_summary(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lead_pipeline_7d_summary(integer) TO service_role;