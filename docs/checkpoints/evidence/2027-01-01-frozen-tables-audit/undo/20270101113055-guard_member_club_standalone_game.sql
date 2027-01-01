CREATE OR REPLACE FUNCTION smarter_private.guard_member_club_standalone_game()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE
  closed text[]:=ARRAY['CLOSED','DELETED','COMPLETED','CANCELLED','CANCELED','FAILED'];
BEGIN
  IF NEW.club_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='union_clubs' THEN
    IF NEW.club_id=NEW.union_id THEN RETURN NEW; END IF;
    IF TG_WHEN='BEFORE' THEN
      IF NEW.joined_at IS NULL THEN
        IF TG_OP='UPDATE' THEN NEW.joined_at:=OLD.joined_at; END IF;
        NEW.joined_at:=coalesce(NEW.joined_at,transaction_timestamp());
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
    ELSIF EXISTS(SELECT FROM public.cash_games WHERE club_id=NEW.club_id AND (enabled OR state<>'dormant'))
      OR EXISTS(SELECT FROM public.tables WHERE club_id=NEW.club_id AND is_private AND NOT coalesce(is_deleted,false) AND NOT coalesce(upper(status)=ANY(closed),false))
      OR EXISTS(SELECT FROM public.tournament_schedules WHERE club_id=NEW.club_id AND active) THEN
      RAISE EXCEPTION 'Close club cash games and schedules before joining a union' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='cash_games' THEN
    IF NEW.enabled IS FALSE AND NEW.state='dormant' THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='tournament_schedules' THEN
    IF NEW.active IS NOT TRUE THEN RETURN NEW; END IF;
  ELSE
    IF upper(NEW.status)=ANY(closed) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
      IF (OLD.club_id,OLD.union_id,OLD.is_private) IS NOT DISTINCT FROM (NEW.club_id,NEW.union_id,NEW.is_private)
         AND NOT coalesce(upper(OLD.status)=ANY(closed),false) THEN RETURN NEW; END IF;
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
  IF EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=NEW.club_id AND m.union_id<>m.club_id) THEN
    RAISE EXCEPTION 'A union member club cannot operate a standalone cash game or tournament' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$body$;
