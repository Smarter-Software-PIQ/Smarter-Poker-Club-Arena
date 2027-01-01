CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(p_source text, p_alertname text, p_severity text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TableStoppedDealing' AND p_severity = 'critical' THEN 'dealing'
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TournamentStopNotSettled' AND p_severity = 'critical' THEN 'money'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('SLOTableHasStalled', 'SLOHandsAreNotBeingDealt', 'EngineHandsStopped',
           'EngineLivenessDead', 'EngineDown', 'EngineScrapeDown', 'EngineDiscoveryStalled', 'EngineFleetThroughputCollapsed', 'MttPlayStopped',
           'MttFleetNotDealing', 'TournamentNeverStarted', 'TournamentFleetUnserved', 'PokerTournamentTableNeverStarted') THEN 'dealing'
    WHEN (p_source = 'engine-alerts-backfill' AND p_alertname = 'ClubArenaEngineKillStorm' AND p_severity = 'critical')
      OR (p_source = 'alertmanager' AND p_alertname IN ('EngineRestartedOutsideTheBreak', 'TablesAreReloadingThemselves')) THEN 'restarts'
    WHEN (p_source = 'owner-operational-notifications' AND p_severity = 'critical'
          AND (p_alertname LIKE 'financial\_incident:%' OR p_alertname LIKE 'guarantee\_bank\_short:%'))
      OR (p_source = 'alertmanager' AND p_alertname IN ('UndeclaredTriggerOnAMoneyTable', 'TournamentCompletedUnpaid', 'SpinPrizeUnpaid')) THEN 'money'
    WHEN p_source = 'engine-cutover-watch' AND p_alertname = 'EngineCutoverMissed' AND p_severity = 'critical' THEN 'releases'
    WHEN p_source = 'daily-window' AND p_alertname = 'DailyWindowLobbyCloseKeepsFailing' AND p_severity = 'critical' THEN 'daily_window'
    WHEN p_source = 'migration-install-watch' AND p_alertname = 'MergedMigrationNotInstalled' AND p_severity = 'critical' THEN 'migrations'
    WHEN p_source = 'cutover-readiness-watch' AND p_alertname = 'CutoverReadinessAtRisk' AND p_severity = 'critical' THEN 'cutover_readiness'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_hand_gap_watch' AND p_severity = 'critical' THEN 'hand_delay'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('DomainRegistrationExpiresWithin21Days', 'DomainRegistrationExpiresWithin7Days') AND p_severity = 'critical' THEN 'domain_renewal'
    WHEN p_source = 'alertmanager' AND p_alertname = 'TlsCertificateExpiresWithin7Days' AND p_severity = 'critical' THEN 'certificate_expiry'
    WHEN p_source = 'hetzner-network-watch' AND p_alertname = 'HetznerPublicIpBlocked' AND p_severity = 'critical' THEN 'hetzner_blocked'
    WHEN p_source = 'hetzner-network-watch' AND p_alertname = 'EngineUnreachableFromOutside' AND p_severity = 'critical' THEN 'engine_unreachable'
    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TournamentDayHeld' AND p_severity = 'critical' THEN 'stage_held'
    WHEN p_source = 'alertmanager' AND p_alertname IN ('TournamentRestartLoop', 'TournamentDatabaseLaneStarved', 'TournamentBustsNotRecorded') AND p_severity = 'critical' THEN 'tournament_frozen'
    WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_bust_backlog_page' AND p_severity = 'critical' THEN 'tournament_frozen'
    WHEN p_source = 'alertmanager' AND p_alertname = 'PokerSettlementBlocked' AND p_severity = 'critical' THEN 'settlement_blocked'
  END;
$function$

