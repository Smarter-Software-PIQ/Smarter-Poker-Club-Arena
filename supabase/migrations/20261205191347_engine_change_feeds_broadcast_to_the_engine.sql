-- 20261205191347_engine_change_feeds_broadcast_to_the_engine
--
-- Reserved by scripts/reserve-migration-version.sh (first reserved as 20261205185536, renamed before push when the transport changed from NOTIFY to broadcast).
--
-- ENGINE-ONLY CHANGE FEEDS LEAVE REALTIME'S WAL POLLER (step 1 of 2).
--
-- WHAT WAS BEING PAID FOR. Supabase Realtime delivers postgres_changes by
-- polling realtime.list_changes(), which logically decodes the WAL and runs
-- wal2json plus realtime.apply_rls() for every change to every table in the
-- supabase_realtime publication. Measured from pg_stat_statements
-- (reset 2026-10-04 00:09 UTC) on 2026-12-05 18:51 UTC: 16,659,523 calls,
-- 618.9 hours of database time, 133.7 ms mean, ~40% of a core nonstop. Over a
-- 3 minute 12 second sample the same day the poller ran 134 times a minute at
-- 81 ms (10.9 s of database time per minute) while the published tables took
-- these changes:
--
--   cash_cluster_events             ~4,700/min (3,000/min retention deletes
--                                   from ca-cash-cluster-events-retention for
--                                   the next ~7 days, then Lightning inserts,
--                                   1.1M/day at the October peak)
--   tournament_manager_wakes            ~60/min
--   tournament_bounty_obligations       ~30/min
--   club_members                        ~40/min
--   everything else together            ~25/min
--
-- 104.8M of the 116M changes published since October 4 were
-- cash_cluster_events, and 2.26M more were tournament_manager_wakes. Neither
-- has a browser subscriber: in Club Arena, the World Hub and every live
-- realtime.subscription row, the only subscriber to cash_cluster_events,
-- tournament_manager_wakes, tournament_bounty_obligations and
-- tournament_deal_votes is the engine itself (one or two service-role
-- subscriptions each). The engine was paying Realtime to tell it about rows
-- the database could tell it about directly.
--
-- WHAT THIS CHANGES. Each of those four tables gets an AFTER trigger that
-- sends the same "a row committed" signal as a PRIVATE Realtime broadcast
-- (realtime.send onto topic engine:change-feed). realtime.send writes one row
-- into realtime.messages inside the writer's transaction, so a rolled-back
-- write sends nothing, and Realtime streams committed messages in commit order
-- over its existing pgoutput slot (supabase_realtime_messages_replication_slot,
-- 16.0M messages since 2026-10-04 already): no wal2json, no per-row
-- apply_rls, no poll.
--
--   event                              fires on                 payload
--   ca_cash_cluster_events             INSERT                   id, game_id, kind, at
--                                                               (+ payload for
--                                                               lightning_top_up_completed)
--   ca_tournament_manager_wakes        INSERT/UPDATE while      the whole row (6 columns)
--                                      consumed_at IS NULL
--   ca_tournament_bounty_obligations   INSERT/UPDATE to state   id, tournament_id, state
--                                      pending or settled
--   ca_tournament_deal_votes           INSERT                   tournament_id
--
-- Each payload carries exactly the fields the engine handler already reads
-- from Realtime's payload.new, and the WHEN clauses only skip rows those
-- handlers already discard (a consumed wake is completion, not a signal; a
-- bounty obligation in any other state is ignored). So the handler sees the
-- same rows in the same order; tournament behaviour does not change.
--
-- WHY NOT LISTEN/NOTIFY. A transaction that queues a NOTIFY takes Postgres's
-- single cluster-wide notification lock at pre-commit and holds it through its
-- commit flush (tests/a-hand-commit-never-takes-the-notify-lock.law.test.ts,
-- 2026-09-26). cash_cluster_events is written inside every Lightning hand
-- commit and the wake/bounty rows inside rebuy and bust transactions, so a
-- NOTIFY here would serialise those commits. realtime.send is an ordinary row
-- insert with no global lock.
--
-- WHO CAN HEAR IT. The topic is private. realtime.messages carries no policy
-- that lets anon or authenticated read or write engine:change-feed, so no
-- browser can join or spoof it; the engine joins as service_role, which
-- Realtime authorizes like every other service_role subscription it holds
-- (all engine postgres_changes subscriptions run as service_role today).
--
-- The engine subscribes once per process
-- (server/src/services/supabase/engineChangeFeed.ts) and keeps its Realtime
-- postgres_changes channels only as the fallback while that broadcast channel
-- is down. Every (re)subscribe drains the durable queues first, as every
-- postgres_changes SUBSCRIBED already did, so a broadcast sent while nobody
-- listened is never a lost wake.
--
-- STEP 2 (a separate migration, merged only after the engine release carrying
-- the feed is sealed and /metrics shows poker_engine_change_feed_connected 1
-- with broadcasts arriving): these four tables leave the publication.
--
-- ALSO: public.wallets leaves the publication now. It has had no subscriber
-- anywhere since the pool was frozen on 2026-08-21: none in Club Arena
-- src/ or server/src, none in the World Hub, none in realtime.subscription.
-- ALTER PUBLICATION ... DROP TABLE takes SHARE UPDATE EXCLUSIVE on the table,
-- which does not conflict with reads or writes.
--
-- SAFETY:
--   * realtime.send catches its own failure (WARNING) and can never fail or
--     roll back the writer. A lost signal is covered by the drain that runs on
--     every engine (re)subscribe and on boot, exactly as a lost Realtime frame
--     was.
--   * The function is SECURITY DEFINER so every writing role (service_role,
--     the engine logins, postgres, cron) can reach realtime.messages; it takes
--     its whole authority from the row it fires for, sends only to the fixed
--     engine topic, and EXECUTE is revoked from everyone (a trigger function is
--     not EXECUTE-checked when it fires). Payloads carry no hole cards or
--     balances beyond the top-up receipt the engine already received.
--   * CREATE TRIGGER takes SHARE ROW EXCLUSIVE on each table. None is a hot
--     relation (scripts/ci/window-queue-rehearsal.mjs HOT_TABLES), each takes
--     at most a few writes a second, and lock_timeout = 1s means a busy table
--     refuses the whole file instead of queueing its writers.
--
-- ROLLBACK:
--   DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.cash_cluster_events;
--   DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_manager_wakes;
--   DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_bounty_obligations;
--   DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_deal_votes;
--   DROP FUNCTION IF EXISTS public.trg_notify_engine_change_feed();
--   ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
--
-- One transaction: one PostgREST schema-cache reload.

BEGIN;

SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION public.trg_notify_engine_change_feed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_channel text;
  v_payload jsonb;
BEGIN
  -- The engine treats each message exactly as the Realtime payload.new it
  -- replaces (server/src/services/supabase/engineChangeFeed.ts). The durable
  -- rows stay the authority: every engine (re)subscribe drains them.
  IF TG_TABLE_NAME = 'cash_cluster_events' THEN
    v_channel := 'ca_cash_cluster_events';
    v_payload := jsonb_build_object('id', NEW.id, 'game_id', NEW.game_id, 'kind', NEW.kind, 'at', NEW.at);
    IF NEW.kind = 'lightning_top_up_completed' THEN
      v_payload := v_payload || jsonb_build_object('payload', NEW.payload);
    END IF;
  ELSIF TG_TABLE_NAME = 'tournament_manager_wakes' THEN
    v_channel := 'ca_tournament_manager_wakes';
    v_payload := to_jsonb(NEW);
  ELSIF TG_TABLE_NAME = 'tournament_bounty_obligations' THEN
    v_channel := 'ca_tournament_bounty_obligations';
    v_payload := jsonb_build_object('id', NEW.id, 'tournament_id', NEW.tournament_id, 'state', NEW.state);
  ELSIF TG_TABLE_NAME = 'tournament_deal_votes' THEN
    v_channel := 'ca_tournament_deal_votes';
    v_payload := jsonb_build_object('tournament_id', NEW.tournament_id);
  ELSE
    RETURN NULL;
  END IF;
  -- Private topic; realtime.send catches its own failure and never fails the writer.
  PERFORM realtime.send(v_payload, v_channel, 'engine:change-feed', true);
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION public.trg_notify_engine_change_feed() IS
  '2026-12-05: engine-only change feeds as private Realtime broadcasts on topic engine:change-feed (events ca_cash_cluster_events, ca_tournament_manager_wakes, ca_tournament_bounty_obligations, ca_tournament_deal_votes). Replaces Realtime postgres_changes for tables whose only subscriber is the engine. Signal only; the engine drains the durable rows on every (re)subscribe. Deliberately not a database notification (see tests/a-hand-commit-never-takes-the-notify-lock.law.test.ts).';

DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.cash_cluster_events;
CREATE TRIGGER z9_notify_engine_change_feed
  AFTER INSERT ON public.cash_cluster_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_notify_engine_change_feed();

DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_manager_wakes;
CREATE TRIGGER z9_notify_engine_change_feed
  AFTER INSERT OR UPDATE ON public.tournament_manager_wakes
  FOR EACH ROW
  WHEN (NEW.consumed_at IS NULL)
  EXECUTE FUNCTION public.trg_notify_engine_change_feed();

DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_bounty_obligations;
CREATE TRIGGER z9_notify_engine_change_feed
  AFTER INSERT OR UPDATE ON public.tournament_bounty_obligations
  FOR EACH ROW
  WHEN (NEW.state IN ('pending', 'settled'))
  EXECUTE FUNCTION public.trg_notify_engine_change_feed();

DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.tournament_deal_votes;
CREATE TRIGGER z9_notify_engine_change_feed
  AFTER INSERT ON public.tournament_deal_votes
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_notify_engine_change_feed();

-- Only the triggers call this (a trigger function is not EXECUTE-checked when
-- it fires); no role needs EXECUTE.
REVOKE ALL ON FUNCTION public.trg_notify_engine_change_feed() FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.wallets;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    RAISE EXCEPTION 'post-check: wallets is still in supabase_realtime';
  END IF;
  -- Step 1 must not take a feed away from the engine before its listener is live.
  IF (SELECT count(*) FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
         AND tablename IN ('cash_cluster_events', 'tournament_manager_wakes',
                           'tournament_bounty_obligations', 'tournament_deal_votes')) <> 4 THEN
    RAISE EXCEPTION 'post-check: an engine change feed left supabase_realtime before step 2';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgname = 'z9_notify_engine_change_feed' AND NOT tgisinternal) <> 4 THEN
    RAISE EXCEPTION 'post-check: expected four engine change feed triggers';
  END IF;
END $$;

COMMIT;
