-- Production's own text on 2027-01-01 of what the fence and the Spins switch call: the bodies a club met before
-- 20270101082219, the ledger check every balance move must pass, and the lanes a cancellation must hold.
CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_treasury    numeric := 0;
  v_club_promo  numeric := 0;
  v_people      numeric := 0;
  v_people_n    int     := 0;
  v_horses      numeric := 0;
  v_horses_n    int     := 0;
  v_agents      numeric := 0;
  v_agents_n    int     := 0;
  v_felt        numeric := 0;
  v_felt_n      int     := 0;
  v_bbj         numeric := 0;
  v_total       numeric := 0;
BEGIN
  SELECT COALESCE(chip_treasury, 0), COALESCE(promo_balance, 0)
    INTO v_treasury, v_club_promo
    FROM clubs WHERE id = p_club_id;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_people, v_people_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND NOT COALESCE(cm.is_bot, false)
         AND NOT COALESCE(p.is_horse, false)
    ) s;

  -- Reported, never blocking. Dan 2026-08-26: "horses keep all there chips."
  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_horses, v_horses_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND (COALESCE(cm.is_bot, false) OR COALESCE(p.is_horse, false))
    ) s;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_agents, v_agents_n
    FROM (
      SELECT COALESCE(a.business_balance,0) + COALESCE(a.player_balance,0)
           + COALESCE(a.promo_balance,0) AS bal
        FROM agents a WHERE a.club_id = p_club_id
    ) s;

  -- Chips on the felt still block: a hand in progress is a player's money.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND ts.left_at IS NULL
     AND COALESCE(ts.stack, 0) <> 0
     AND NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(COALESCE(main_balance,0) + COALESCE(backup_balance,0)
                    + COALESCE(promo_balance,0)), 0)
    INTO v_bbj
    FROM bbj_pools WHERE club_id = p_club_id AND union_id IS NULL;

  -- v_horses is deliberately absent from this sum.
  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj;

  RETURN jsonb_build_object(
    'club_id',         p_club_id,
    'is_empty',        (v_total = 0),
    'total',           v_total,
    'club_treasury',   v_treasury,
    'club_promo',      v_club_promo,
    'member_wallets',  v_people,
    'member_count',    v_people_n,
    'horse_wallets',   v_horses,
    'horse_count',     v_horses_n,
    'horses_block',    false,
    'agent_wallets',   v_agents,
    'agent_count',     v_agents_n,
    'chips_on_felt',   v_felt,
    'open_seats',      v_felt_n,
    'bbj_pool',        v_bbj
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.sync_agent_wallet_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$ BEGIN IF NEW.agent_wallet_balance IS DISTINCT FROM OLD.agent_wallet_balance THEN NEW.business_balance := NEW.agent_wallet_balance; ELSIF NEW.business_balance IS DISTINCT FROM OLD.business_balance THEN NEW.agent_wallet_balance := NEW.business_balance; END IF; IF NEW.player_wallet_balance IS DISTINCT FROM OLD.player_wallet_balance THEN NEW.player_balance := NEW.player_wallet_balance; ELSIF NEW.player_balance IS DISTINCT FROM OLD.player_balance THEN NEW.player_wallet_balance := NEW.player_balance; END IF; IF NEW.promo_wallet_balance IS DISTINCT FROM OLD.promo_wallet_balance THEN NEW.promo_balance := NEW.promo_wallet_balance; ELSIF NEW.promo_balance IS DISTINCT FROM OLD.promo_balance THEN NEW.promo_wallet_balance := NEW.promo_balance; END IF; RETURN NEW; END; $function$
;
CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- Match the mint's row lock before checking the balances the union receives.
  -- @lifecycle-exclusive-lock: nothing may reach the club's balances between this check and the join.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;

  -- ONE WEEK, ONE BOOK. The rakeback book holds one row per player per week and
  -- refuses a week whose rake was recorded under two books, and that refusal stops
  -- the union's whole close. A club that took rake on its own this week joins
  -- once the week has turned.
  IF smarter_private.club_rake_recorded(NEW.club_id, NULL, public.fn_union_week_start(now()), 'infinity') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club has taken rake of its own this week and cannot join a union until the week turns.',
      HINT    = 'The accounting week turns Monday at 12:00 AM Pacific. Join after that, before the club deals a raked game.';
  END IF;

  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This club still holds chips and cannot join a union yet.',
    DETAIL  = format(
      'treasury %s, club promo %s, member wallets %s across %s members, horse bankrolls %s across %s horses, agent wallets %s across %s agents, %s on the felt in %s open seats, BBJ pool %s. Total %s.',
      b->>'club_treasury', b->>'club_promo',
      b->>'member_wallets', b->>'member_count',
      b->>'horse_wallets', b->>'horse_count',
      b->>'agent_wallets', b->>'agent_count',
      b->>'chips_on_felt', b->>'open_seats',
      b->>'bbj_pool', b->>'total'),
    HINT    = 'Cash your players and agents down to zero, close the tables and empty the treasury first. Once the club is in the union, the union funds it.';
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_deactivate(p_club_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid;
  v_kind text;
  v_pool public.spin_bonus_pools%ROWTYPE;
  v_live_games integer := 0;
  v_seed_returned numeric := 0;
  v_wallet_after numeric := NULL;
  v_balance_after numeric := 0;
  v_seed_returned_total numeric := 0;
  v_actor uuid := COALESCE(p_actor, auth.uid(),
    '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);
BEGIN
  v_owner := public.fn_spin_reserve_pool(p_club_id);
  v_kind := public.fn_spin_owner_kind(v_owner);

  SELECT * INTO v_pool
    FROM public.spin_bonus_pools
   WHERE club_id = v_owner
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Spin Reserve Not Found For Owner %', v_owner;
  END IF;

  UPDATE public.spin_bonus_pools
     SET is_active = false,
         deactivated_at = now(),
         updated_at = now()
   WHERE club_id = v_owner;

  SELECT count(*)::integer INTO v_live_games
    FROM public.tournaments t
   WHERE upper(COALESCE(t.tournament_type::text, '')) = 'SPIN'
     AND t.club_id = ANY(ARRAY(
       SELECT v_owner WHERE public.fn_spin_reserve_owner(v_owner) = v_owner
       UNION ALL
       SELECT c.id FROM public.clubs c WHERE c.union_id = v_owner AND c.id <> v_owner
     ))
     AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED');

  IF COALESCE(v_pool.seeded_amount, 0) > 0
     AND v_pool.seed_source_wallet IS NOT NULL
     AND v_live_games = 0
     AND v_pool.balance >= v_pool.seeded_amount
  THEN
    -- This is one transfer represented by two balance-store updates. Suppress
    -- the generic per-store writers and append one explicit journal row, so a
    -- stale pooled-session category can never misclassify a seed return as
    -- rake (and the same transfer is never counted twice).
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
    PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '1', true);

    v_wallet_after := public.fn_spin_move_owner_wallet(
      v_owner,
      v_kind,
      v_pool.seed_source_wallet,
      v_pool.seeded_amount
    );
    IF v_wallet_after IS NULL THEN
      RAISE EXCEPTION 'Spin Seed Could Not Be Returned To % %',
        v_kind, v_pool.seed_source_wallet;
    END IF;

    UPDATE public.spin_bonus_pools
       SET balance = balance - v_pool.seeded_amount,
           seeded_amount = 0,
           seed_returned_amount = seed_returned_amount + v_pool.seeded_amount,
           seed_returned_at = now(),
           updated_at = now()
     WHERE club_id = v_owner
     RETURNING balance INTO v_balance_after;

    v_seed_returned := v_pool.seeded_amount;
    v_seed_returned_total := COALESCE(v_pool.seed_returned_amount, 0) + v_seed_returned;

    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label,
       to_type, to_entity_id, to_label, amount, category,
       club_id, union_id, description, idempotency_key,
       pre_from_balance, post_from_balance, pre_to_balance, post_to_balance,
       metadata)
    VALUES
      (v_actor, 'spin_reserve', v_pool.id, 'spin_bonus_pools.balance',
       CASE WHEN v_kind = 'union' THEN 'union_bank' ELSE 'club_treasury' END,
       v_owner,
       CASE WHEN v_kind = 'union' THEN 'union_wallets.' || v_pool.seed_source_wallet
            ELSE 'clubs.' || v_pool.seed_source_wallet END,
       v_seed_returned, 'reversal',
       CASE WHEN v_kind = 'club' THEN v_owner END,
       CASE WHEN v_kind = 'union' THEN v_owner END,
       'Outstanding Spin Seed Returned After Deactivation And Final Settlement',
       format('spin-deactivation-seed-return:%s:%s', v_owner, v_seed_returned_total),
       v_pool.balance, v_balance_after,
       v_wallet_after - v_seed_returned, v_wallet_after,
       jsonb_build_object('economic_event', 'spin_seed_return',
                          'live_games_at_return', v_live_games,
                          'source_wallet', v_pool.seed_source_wallet));

    INSERT INTO public.spin_reserve_ledger
      (club_id, kind, amount, balance_after, note)
    VALUES
      (v_owner, 'seed_return', -v_seed_returned, v_balance_after,
       format('inactive board seed returned to %s %s after all live Spins settled',
              v_kind, v_pool.seed_source_wallet));
  ELSE
    v_balance_after := v_pool.balance;
  END IF;

  IF v_kind = 'union' THEN
    UPDATE public.clubs
       SET spins_enabled = false,
           spins_preseed_amount = CASE WHEN v_seed_returned > 0 THEN 0
                                       ELSE spins_preseed_amount END,
           updated_at = now()
     WHERE union_id = v_owner;
  ELSE
    UPDATE public.clubs
       SET spins_enabled = false,
           spins_preseed_amount = CASE WHEN v_seed_returned > 0 THEN 0
                                       ELSE spins_preseed_amount END,
           updated_at = now()
     WHERE id = v_owner;
  END IF;

  INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
  VALUES (
    v_owner,
    'deactivation',
    0,
    v_balance_after,
    CASE
      WHEN v_seed_returned > 0 THEN
        format('Spins deactivated; %s seed chips returned after all live games settled',
               v_seed_returned)
      WHEN v_live_games > 0 THEN
        format('Spins deactivated; seed remains locked behind %s live games', v_live_games)
      ELSE 'Spins deactivated; no outstanding refundable seed'
    END
  );

  PERFORM set_config('app.ledger_autoskip_clubs', '', true);
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '', true);

  RETURN jsonb_build_object(
    'ok', true,
    'owner_id', v_owner,
    'balance', v_balance_after,
    'live_games', v_live_games,
    'seed_returned', v_seed_returned,
    'source_wallet_after', v_wallet_after
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_autoledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  spec text; col text; acct text;
  o jsonb; nn jsonb;
  d numeric; oldv numeric; newv numeric;
  cat text; cp text; cpid uuid; cplbl text;
  v_club uuid; v_union uuid; v_entity uuid; v_guc_club uuid;
  actor uuid;
  v_st text; v_msg text;
BEGIN
  IF current_setting('app.ledger_autoskip_' || TG_TABLE_NAME, true) = '1' THEN
    RETURN NEW;
  END IF;

  o  := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  nn := to_jsonb(NEW);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');
  cp  := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN cpid := NULL;
  END;
  /* THE COUNTERPARTY NAMES ITS COLUMN (2026-10-04). A union wallet holds six
     balances and a promo bank lives on three kinds of owner, so the side this
     trigger writes for a declared union_wallet or promo_wallet counterparty
     carries the column the caller declared on app.ledger_counterparty_label.
     A label that cannot belong to the declared counterparty is not written:
     a stale declaration never names the wrong account. */
  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'bbj_pool' AND cplbl = 'bbj_pools.main_balance' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;
  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  /* THE JOURNAL LEG NAMES THE CLUB THE MONEY LANDED IN (2026-09-20).
     union_wallets and unions are the only autoledgered tables with no
     club_id column - `nn ? 'club_id'` is key EXISTENCE, so a table
     that has the column takes the arm above even when it is NULL. Before
     today every leg journalled from those two was written club-less, and
     fn_chip_drift_since_baseline filters movements on club_id IS NOT
     NULL while counting the balance they explain, so correctly paid
     union-hosted prizes were reported as member drift.
     A payer that knows the club declares it on
     app.ledger_autoledger_club_id, transaction-scoped, and clears it
     beside the autoskips. It is deliberately NOT app.ledger_club_id:
     that name is taken and decides which club a WALLET credit is paid
     into (atomic_credit_wallet_and_log, atomic_deduct_wallet_and_log,
     log_wallet_transaction), so borrowing it would let a rakeback
     close's club leak onto a union leg and would move real money when
     cleared. Read through an exception guard exactly as cpid is above:
     a malformed value must never abort a chip movement. */
  BEGIN
    v_guc_club := NULLIF(current_setting('app.ledger_autoledger_club_id', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN v_guc_club := NULL;
  END;
  v_club := CASE
    WHEN TG_TABLE_NAME = 'clubs' THEN (nn->>'id')::uuid
    WHEN nn ? 'club_id' THEN NULLIF(nn->>'club_id','')::uuid
    ELSE v_guc_club END;
  v_union := CASE
    WHEN TG_TABLE_NAME = 'unions' THEN (nn->>'id')::uuid
    WHEN nn ? 'union_id' THEN NULLIF(nn->>'union_id','')::uuid
    ELSE NULL END;
  v_entity := CASE
    WHEN TG_TABLE_NAME = 'agents' THEN NULLIF(nn->>'user_id','')::uuid
    WHEN TG_TABLE_NAME = 'club_members' THEN NULLIF(nn->>'user_id','')::uuid
    ELSE COALESCE(NULLIF(nn->>'id','')::uuid, v_club, v_union) END;

  FOR i IN 0 .. TG_NARGS - 1 LOOP
    spec := TG_ARGV[i];
    col  := split_part(spec, '=', 1);
    acct := split_part(spec, '=', 2);
    oldv := COALESCE(NULLIF(o->>col,'')::numeric, 0);
    newv := COALESCE(NULLIF(nn->>col,'')::numeric, 0);
    d := round(newv - oldv, 2);
    CONTINUE WHEN d = 0;
    /* THE AUTOLEDGER NEVER JOURNALS AN ACCOUNT TO ITSELF (2026-10-15). A leg
       whose counterparty is this very account, unlabelled, is from and to the
       same account (2026-10-06 15:42 KF player to three club treasuries;
       2026-09-17 16:39/16:41 treasury to promo). It nets to zero in every
       tally, so it is not written. A bbj_pool, a union_wallet and a promo bank
       off a club hold more than one column under one key, and their bare
       self-legs are the only record of which column moved: kept. */
    CONTINUE WHEN cp = acct AND cpid IS NOT DISTINCT FROM v_entity AND cplbl IS NULL
              AND acct NOT IN ('bbj_pool', 'union_wallet')
              AND (acct <> 'promo_wallet' OR TG_TABLE_NAME = 'clubs');

    BEGIN
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, union_id, description,
         pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
      VALUES (actor,
        CASE WHEN d > 0 THEN cp   ELSE acct END,
        CASE WHEN d > 0 THEN cpid ELSE v_entity END,
        CASE WHEN d > 0 THEN cplbl ELSE TG_TABLE_NAME || '.' || col END,
        CASE WHEN d > 0 THEN acct ELSE cp END,
        CASE WHEN d > 0 THEN v_entity ELSE cpid END,
        CASE WHEN d > 0 THEN TG_TABLE_NAME || '.' || col ELSE cplbl END,
        abs(d), cat, v_club, v_union,
        'auto-ledgered ' || TG_TABLE_NAME || '.' || col || ' delta ' || d::text,
        CASE WHEN d < 0 THEN oldv END, CASE WHEN d < 0 THEN newv END,
        CASE WHEN d > 0 THEN oldv END, CASE WHEN d > 0 THEN newv END);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;
  END LOOP;

  RETURN NEW;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL::uuid, p_settlement_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_t text;
BEGIN
  -- validate against the LIVE vocabulary so this can never lag a CHECK change
  IF p_category IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_category_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_category || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: category % is not in the ledger vocabulary - add it to chip_ledger_category_check FIRST, then declare it', p_category;
  END IF;
  IF p_counterparty IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_from_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_counterparty || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: counterparty % is not in the ledger vocabulary - add it to the from/to type CHECKs FIRST, then declare it', p_counterparty;
  END IF;

  PERFORM set_config('app.ledger_category', p_category, true);
  PERFORM set_config('app.ledger_counterparty', p_counterparty, true);
  PERFORM set_config('app.ledger_counterparty_entity',
                     COALESCE(p_counterparty_entity::text, ''), true);
  /* A COUNTERPARTY NAMES ITS COLUMN, AND A NEW DECLARATION FORGETS THE LAST
     ONE'S (2026-10-04). A union wallet holds six balances; the caller whose
     counterparty is one of them names it on app.ledger_counterparty_label
     after this call, and fn_ca_autoledger writes it on that side. */
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  IF p_settlement_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_settlement', p_settlement_id::text, true);
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM set_config('app.ledger_idempotency_key', p_idempotency_key, true);
  END IF;
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_autoskip_tables LOOP
      IF v_t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_declare_ledger: bad autoskip table name %', v_t;
      END IF;
      PERFORM set_config('app.ledger_autoskip_' || v_t, '1', true);
    END LOOP;
  END IF;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_save(p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v jsonb;
  t text;
BEGIN
  v := jsonb_build_object(
    'app.ledger_category',            COALESCE(current_setting('app.ledger_category', true), ''),
    'app.ledger_counterparty',        COALESCE(current_setting('app.ledger_counterparty', true), ''),
    'app.ledger_counterparty_entity', COALESCE(current_setting('app.ledger_counterparty_entity', true), ''),
    'app.ledger_counterparty_label',  COALESCE(current_setting('app.ledger_counterparty_label', true), ''));
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH t IN ARRAY p_autoskip_tables LOOP
      IF t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_ledger_declaration_save: bad autoskip table name %', t;
      END IF;
      v := v || jsonb_build_object('app.ledger_autoskip_' || t,
                                   COALESCE(current_setting('app.ledger_autoskip_' || t, true), ''));
    END LOOP;
  END IF;
  RETURN v;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_restore(p_saved jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT key, value FROM jsonb_each_text(COALESCE(p_saved, '{}'::jsonb)) LOOP
    IF r.key !~ '^app\.ledger_(category|counterparty|counterparty_entity|counterparty_label|autoskip_[a-z_]+)$' THEN
      RAISE EXCEPTION 'fn_ca_ledger_declaration_restore: % is not a ledger declaration setting', r.key;
    END IF;
    PERFORM set_config(r.key, COALESCE(r.value, ''), true);
  END LOOP;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_move_owner_wallet(p_owner_id uuid, p_owner_kind text, p_wallet text, p_delta numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_after numeric;
BEGIN
  /* ZERO-DRIFT phase 6: declare the ledger identity of the spin margin flow.
     Positive delta = spin margin landing with the owner (rake, from the spin
     reserve); negative delta = the owner funding the spin pool (overlay). */
  /* NON-DESTRUCTIVE DECLARATION. A caller that has already said what
     this movement is knows more than this function does: fn_spin_settle_game
     declares treasury_transfer / club_treasury / <club> and autoskips clubs,
     because the seed return is ONE transfer represented by two balance-store
     updates. Overwriting that unconditionally is what wrote
     e23f4387-495a-4530-8b5d-eef334869ec3 -- spin_reserve -> spin_reserve with
     no destination entity, 2624.78 leaving the pool and arriving nowhere --
     and left Deep Stack Society reading +2,624.78 of treasury drift from
     2026-09-18. fn_ca_declare_ledger set_config's ALL THREE GUCs every call,
     including the counterparty entity, so the caller lost the entity too.
     The default below stays 'spin_reserve': this function moves the OWNER's
     wallet, whose counterparty genuinely is the spin reserve. */
  IF NULLIF(current_setting('app.ledger_counterparty', true), '') IS NULL THEN
    PERFORM public.fn_ca_declare_ledger(
      CASE WHEN p_delta >= 0 THEN 'rake' ELSE 'overlay' END, 'spin_reserve');
  END IF;

  IF p_owner_kind = 'union' THEN
    IF p_wallet NOT IN ('chip_balance','promo_wallet','rake_wallet','spin_reserve_wallet') THEN
      RAISE EXCEPTION 'unknown union wallet %', p_wallet;
    END IF;

    PERFORM set_config('app.uwt_selfjournal', '1', true);

    EXECUTE format(
      'UPDATE public.union_wallets SET %I = %I + $1, updated_at = now()
        WHERE union_id = $2 AND %I + $1 >= 0 RETURNING %I',
      p_wallet, p_wallet, p_wallet, p_wallet)
      INTO v_after USING p_delta, p_owner_id;

    IF v_after IS NOT NULL AND round(p_delta, 2) <> 0 THEN
      INSERT INTO public.union_wallet_transactions
        (union_id, wallet, direction, amount, balance_after, tx_type, notes)
      VALUES
        (p_owner_id, p_wallet,
         CASE WHEN p_delta > 0 THEN 'credit' ELSE 'debit' END,
         abs(round(p_delta, 2)), v_after,
         CASE WHEN p_delta > 0 THEN 'spin_seed_return' ELSE 'spin_pool_funding' END,
         CASE WHEN p_delta > 0
              THEN 'Spin reserve seed instalment returned to the union '
                || p_wallet || ' (fn_spin_move_owner_wallet)'
              ELSE 'Union ' || p_wallet || ' funded the spin reserve '
                || '(fn_spin_move_owner_wallet)' END);
    END IF;

    PERFORM set_config('app.uwt_selfjournal', '', true);
  ELSE
    IF p_wallet NOT IN ('chip_treasury','promo_balance') THEN
      RAISE EXCEPTION 'unknown club wallet %', p_wallet;
    END IF;
    EXECUTE format(
      'UPDATE public.clubs SET %I = COALESCE(%I,0) + $1
        WHERE id = $2 AND COALESCE(%I,0) + $1 >= 0 RETURNING %I',
      p_wallet, p_wallet, p_wallet, p_wallet)
      INTO v_after USING p_delta, p_owner_id;
  END IF;
  RETURN v_after;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_pool(p_club_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_owner uuid;
BEGIN
  v_owner := public.fn_spin_reserve_owner(p_club_id);

  -- A LOOKUP NEVER WRITES AN EXISTING POOL (20261126215837). An INSERT ...
  -- ON CONFLICT DO NOTHING still fires the BEFORE ROW triggers (the
  -- retired-club guard key-share-locks the club row), and the Spin draw calls
  -- this once per recent Spin, so an existing pool is answered by a read.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools p WHERE p.club_id = v_owner) THEN
    RETURN v_owner;
  END IF;

  INSERT INTO public.spin_bonus_pools (club_id, owner_kind)
  VALUES (v_owner,
          CASE WHEN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_owner)
               THEN 'union' ELSE 'club' END)
  ON CONFLICT (club_id) DO NOTHING;

  RETURN v_owner;
END; $function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_owner(p_club_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id),
    p_club_id
  );
$function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_owner_kind(p_owner_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_owner_id)
              THEN 'union' ELSE 'club' END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_tally_add(p_key text, p_side text, p_delta numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  t jsonb;
  e jsonb;
  v numeric;
BEGIN
  /* The tally lives in a transaction-local setting, so it is undone with the
     transaction and with any subtransaction (a plpgsql EXCEPTION block) that
     rolls back the write it counted. A SET clause on a function restores only
     the variables it names at exit (measured on production 2026-10-01: a
     set_config(..., true) made inside a SET search_path function was still
     set after it returned), so pinning search_path here does not lose the
     tally. Every object is named by schema regardless. */
  IF p_key IS NULL OR p_delta IS NULL OR round(p_delta, 2) = 0 THEN
    RETURN;
  END IF;
  t := COALESCE(NULLIF(current_setting('ca.ledger_tally', true), '')::jsonb, '{}'::jsonb);
  e := COALESCE(t -> p_key, '{"b":0,"l":0}'::jsonb);
  IF NOT (e ? 'q') THEN
    -- The top-level statement that first touched this account in this
    -- transaction: the name of the door, for the refusal and the finding
    -- (CLAUDE.md 10.86: a refusal names its writer).
    e := e || jsonb_build_object('q', left(COALESCE(current_query(), ''), 300));
  END IF;
  v := round(COALESCE((e ->> p_side)::numeric, 0) + p_delta, 2);
  e := jsonb_set(e, ARRAY[p_side], to_jsonb(v), true);
  t := t || jsonb_build_object(p_key, e);
  PERFORM set_config('ca.ledger_tally', t::text, true);
  PERFORM set_config('ca.ledger_tally_ver',
                     (COALESCE(NULLIF(current_setting('ca.ledger_tally_ver', true), ''), '0')::bigint + 1)::text,
                     true);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_tally_key(p_type text, p_entity uuid, p_club uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_union uuid;
  v_club uuid;
BEGIN
  /* The account a ledger side belongs to, in the covered set, or NULL when the
     side is not a chip store. The conventions are the ones every live writer
     already meets (measured 2026-10-01, seven days, 1,946,078 legs; extended
     2026-10-02 over the same seven days): a player_wallet leg names the user
     and the club; a union leg names the wallet row (fn_ca_autoledger) or the
     union (a declaring payer); a bbj_pool leg names the pool row; a
     table_stack leg names the table; a promo or agent leg names its holder
     (user, club or union); a club wallet or insurance leg names the
     club_wallets row or the club; a spin_reserve leg names the pool (10 of 10
     entities in seven days); a prize or bounty liability leg names the
     tournament (20,169 of 20,169 entities in a day, every one with an escrow
     row); a ticket escrow leg names the ticket, and every issued ticket is one
     float (fn_ca_ticket_escrow_float). */
  CASE p_type
    WHEN 'player_wallet' THEN
      RETURN 'player_wallet:' || COALESCE(p_entity::text, 'null') || ':' || COALESCE(p_club::text, 'null');
    WHEN 'club_treasury' THEN
      RETURN 'club_treasury:' || COALESCE(p_entity::text, 'null');
    WHEN 'table_stack' THEN
      IF p_entity IS NULL OR public.fn_ca_felt_counts_table(p_entity) THEN
        RETURN 'table_stack';
      END IF;
      RETURN NULL;  -- a tournament or Diamond table is not on the cash felt
    WHEN 'union_bank', 'union_wallet' THEN
      SELECT w.union_id INTO v_union FROM public.union_wallets w WHERE w.id = p_entity;
      RETURN p_type || ':' || COALESCE(v_union, p_entity)::text;
    WHEN 'bbj_pool' THEN
      RETURN 'bbj_pool:' || COALESCE(p_entity::text, 'null');
    -- 2026-10-02: every remaining chip store
    WHEN 'agent_wallet' THEN
      RETURN p_type || ':' || COALESCE(p_entity::text, 'null') || ':' || COALESCE(p_club::text, 'null');
    WHEN 'promo_wallet' THEN
      -- Club and union promo banks retain their original global identities.
      -- A user's promo account is scoped to the club that holds its balance.
      IF p_entity IS NULL OR EXISTS(SELECT 1 FROM public.clubs WHERE id=p_entity)
        OR EXISTS(SELECT 1 FROM public.unions WHERE id=p_entity) THEN
        RETURN p_type || ':' || COALESCE(p_entity::text, 'null');
      END IF;
      RETURN p_type || ':' || p_entity::text || ':' || COALESCE(p_club::text, 'null');
    WHEN 'club_wallet', 'insurance_bank' THEN
      SELECT cw.club_id INTO v_club FROM public.club_wallets cw WHERE cw.id = p_entity;
      RETURN p_type || ':' || COALESCE(COALESCE(v_club, p_entity)::text, 'null');
    WHEN 'spin_reserve' THEN
      RETURN 'spin_reserve:' || COALESCE(p_entity::text, 'null');
    WHEN 'prize_liability', 'bounty_liability' THEN
      IF p_entity IS NOT NULL AND NOT public.fn_ca_tournament_counts(p_entity) THEN
        RETURN NULL;  -- a Diamond event's liability is Diamonds in custody
      END IF;
      RETURN 'tournament_liability:' || COALESCE(p_entity::text, 'null');
    WHEN 'escrow' THEN
      RETURN 'ticket_escrow';
    WHEN 'opening_setup', 'leaderboard_round' THEN
      RETURN p_type || ':' || COALESCE(p_entity::text, 'null');
    ELSE
      RETURN NULL;
  END CASE;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_tally_pair(p_k_old text, p_v_old numeric, p_k_new text, p_v_new numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  /* One balance column of one row, before and after. A row that changes
     account (a membership changing club, a ticket leaving 'issued') leaves one
     account and arrives in another; both sides are counted. A NULL key is a
     side that does not exist (an INSERT's OLD, a DELETE's NEW, a Diamond
     event), and fn_ca_ledger_tally_add ignores it. */
  IF p_k_old IS NOT DISTINCT FROM p_k_new THEN
    PERFORM public.fn_ca_ledger_tally_add(p_k_new, 'b', COALESCE(p_v_new, 0) - COALESCE(p_v_old, 0));
  ELSE
    PERFORM public.fn_ca_ledger_tally_add(p_k_old, 'b', -COALESCE(p_v_old, 0));
    PERFORM public.fn_ca_ledger_tally_add(p_k_new, 'b', COALESCE(p_v_new, 0));
  END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_tally_balance_move()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  o jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  n jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  k_old text; k_new text;
  v_old numeric := 0; v_new numeric := 0;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'club_members' THEN
      IF o IS NOT NULL THEN
        k_old := 'player_wallet:' || COALESCE(o ->> 'user_id', 'null') || ':' || COALESCE(o ->> 'club_id', 'null');
        v_old := COALESCE((o ->> 'chip_balance')::numeric, 0);
      END IF;
      IF n IS NOT NULL THEN
        k_new := 'player_wallet:' || COALESCE(n ->> 'user_id', 'null') || ':' || COALESCE(n ->> 'club_id', 'null');
        v_new := COALESCE((n ->> 'chip_balance')::numeric, 0);
      END IF;
    WHEN 'clubs' THEN
      IF o IS NOT NULL THEN
        k_old := 'club_treasury:' || (o ->> 'id');
        v_old := COALESCE((o ->> 'chip_treasury')::numeric, 0) + COALESCE((o ->> 'chip_pool')::numeric, 0);
      END IF;
      IF n IS NOT NULL THEN
        k_new := 'club_treasury:' || (n ->> 'id');
        v_new := COALESCE((n ->> 'chip_treasury')::numeric, 0) + COALESCE((n ->> 'chip_pool')::numeric, 0);
      END IF;
    WHEN 'table_seats' THEN
      /* A seat is on the felt while it is occupied (left_at IS NULL) and its
         table is a cash chip table. A vacated seat's stack has left the felt
         whether or not the row zeroes it, which is exactly what
         fn_log_seat_stack_exit records and what a cash-out leg explains. */
      k_old := 'table_stack'; k_new := 'table_stack';
      IF o IS NOT NULL AND (o ->> 'left_at') IS NULL
         AND public.fn_ca_felt_counts_table((o ->> 'table_id')::uuid) THEN
        v_old := COALESCE((o ->> 'stack')::numeric, 0);
      END IF;
      IF n IS NOT NULL AND (n ->> 'left_at') IS NULL
         AND public.fn_ca_felt_counts_table((n ->> 'table_id')::uuid) THEN
        v_new := COALESCE((n ->> 'stack')::numeric, 0);
      END IF;
    WHEN 'table_pending_addons' THEN
      /* The add-on's leg lands at request time; the chips wait here until the
         hand ends. They are on the felt the whole time (fn_ca_supply_snapshot
         pending_addons, 2026-09-12), so resolving one is not a movement. */
      k_old := 'table_stack'; k_new := 'table_stack';
      IF o IS NOT NULL AND (o ->> 'resolved_at') IS NULL
         AND public.fn_ca_felt_counts_table((o ->> 'table_id')::uuid) THEN
        v_old := COALESCE((o ->> 'amount')::numeric, 0);
      END IF;
      IF n IS NOT NULL AND (n ->> 'resolved_at') IS NULL
         AND public.fn_ca_felt_counts_table((n ->> 'table_id')::uuid) THEN
        v_new := COALESCE((n ->> 'amount')::numeric, 0);
      END IF;
    WHEN 'hand_atomic_commits' THEN
      /* THE FEES A HAND TAKES OFF ITS SEATS STAY ON THE FELT UNTIL THEIR LEGS
         ARE POSTED (20261001231409). The accepted-hand transaction moves the
         seats by inflow - rake - bbj and writes no leg for the fees. Their
         legs - table_stack -> union_wallet or chip_retirement for the rake,
         table_stack -> bbj_pool for the drop, the insurance bank's leg for the
         inflow - are posted by fn_ca_process_hand_post_commit_obligations in
         a LATER transaction, under the club wallet, VIP carry and pool locks
         the commit path must not wait on. So the hand's own receipt carries
         the fees as felt from the moment its envelope is stored until the
         moment that envelope completes - in the same transaction that posts
         the legs. Each transaction balances on its own, and a hand whose
         second half has not run yet reads as fees still on the felt, never as
         chips that vanished. Scoped exactly like the seat: the cash chip felt. */
      k_old := 'table_stack'; k_new := 'table_stack';
      IF o IS NOT NULL AND (o ->> 'post_commit_payload') IS NOT NULL
         AND (o ->> 'post_commit_completed_at') IS NULL
         AND public.fn_ca_felt_counts_table((o ->> 'table_id')::uuid) THEN
        v_old := COALESCE((o -> 'stack_result' ->> 'rake')::numeric, 0)
               + COALESCE((o -> 'stack_result' ->> 'bbj')::numeric, 0)
               - COALESCE((o -> 'stack_result' ->> 'inflow')::numeric, 0);
      END IF;
      IF n IS NOT NULL AND (n ->> 'post_commit_payload') IS NOT NULL
         AND (n ->> 'post_commit_completed_at') IS NULL
         AND public.fn_ca_felt_counts_table((n ->> 'table_id')::uuid) THEN
        v_new := COALESCE((n -> 'stack_result' ->> 'rake')::numeric, 0)
               + COALESCE((n -> 'stack_result' ->> 'bbj')::numeric, 0)
               - COALESCE((n -> 'stack_result' ->> 'inflow')::numeric, 0);
      END IF;
    WHEN 'cash_rake_pending' THEN
      /* A CASH HAND'S RAKE WAITS ON THE FELT IN ITS OWN ROW (20261118). The
         hand's envelope completes without crediting the shared union wallet
         row: it stores the rake here, and the hand's own projection
         continuation banks it through atomic_distribute_rake and deletes the
         row in one transaction. While the row exists the rake is still on the
         felt by the journal, exactly as the envelope carried it, so the
         envelope's transaction and the banking transaction each balance on
         their own. Scoped like the seat: the cash chip felt. */
      k_old := 'table_stack'; k_new := 'table_stack';
      IF o IS NOT NULL AND public.fn_ca_felt_counts_table((o ->> 'table_id')::uuid) THEN
        v_old := COALESCE((o ->> 'amount')::numeric, 0);
      END IF;
      IF n IS NOT NULL AND public.fn_ca_felt_counts_table((n ->> 'table_id')::uuid) THEN
        v_new := COALESCE((n ->> 'amount')::numeric, 0);
      END IF;
    WHEN 'hand_bank_obligation_pending' THEN
      /* A CASH HAND'S BBJ DROP AND INSURANCE LEG WAIT ON THE FELT IN THEIR OWN
         ROWS (20261118071728). The envelope completes without touching the
         union's shared BBJ pool or insurance bank: it stores each obligation
         here, and the hand's projection continuation makes the call and
         deletes the row in one transaction. While the row exists its
         felt_amount (the drop; premium - payout for insurance) is still on
         the felt by the journal, exactly as the hand's receipt carried it.
         Scoped like the seat: the cash chip felt. */
      k_old := 'table_stack'; k_new := 'table_stack';
      IF o IS NOT NULL AND public.fn_ca_felt_counts_table((o ->> 'table_id')::uuid) THEN
        v_old := COALESCE((o ->> 'felt_amount')::numeric, 0);
      END IF;
      IF n IS NOT NULL AND public.fn_ca_felt_counts_table((n ->> 'table_id')::uuid) THEN
        v_new := COALESCE((n ->> 'felt_amount')::numeric, 0);
      END IF;
    WHEN 'union_wallets' THEN
      /* Two accounts on one row: the bank (chip_balance) and the five
         operating wallets, both keyed by the union. */
      IF o IS NOT NULL THEN
        PERFORM public.fn_ca_ledger_tally_add('union_bank:' || (o ->> 'union_id'), 'b',
                  -COALESCE((o ->> 'chip_balance')::numeric, 0));
        k_old := 'union_wallet:' || (o ->> 'union_id');
        v_old := COALESCE((o ->> 'rake_wallet')::numeric, 0) + COALESCE((o ->> 'bbj_wallet')::numeric, 0)
               + COALESCE((o ->> 'promo_wallet')::numeric, 0) + COALESCE((o ->> 'insurance_wallet')::numeric, 0)
               + COALESCE((o ->> 'spin_reserve_wallet')::numeric, 0);
      END IF;
      IF n IS NOT NULL THEN
        PERFORM public.fn_ca_ledger_tally_add('union_bank:' || (n ->> 'union_id'), 'b',
                  COALESCE((n ->> 'chip_balance')::numeric, 0));
        k_new := 'union_wallet:' || (n ->> 'union_id');
        v_new := COALESCE((n ->> 'rake_wallet')::numeric, 0) + COALESCE((n ->> 'bbj_wallet')::numeric, 0)
               + COALESCE((n ->> 'promo_wallet')::numeric, 0) + COALESCE((n ->> 'insurance_wallet')::numeric, 0)
               + COALESCE((n ->> 'spin_reserve_wallet')::numeric, 0);
      END IF;
    WHEN 'bbj_pools' THEN
      IF o IS NOT NULL THEN
        k_old := 'bbj_pool:' || (o ->> 'id');
        v_old := COALESCE((o ->> 'main_balance')::numeric, 0) + COALESCE((o ->> 'backup_balance')::numeric, 0)
               + COALESCE((o ->> 'promo_balance')::numeric, 0);
      END IF;
      IF n IS NOT NULL THEN
        k_new := 'bbj_pool:' || (n ->> 'id');
        v_new := COALESCE((n ->> 'main_balance')::numeric, 0) + COALESCE((n ->> 'backup_balance')::numeric, 0)
               + COALESCE((n ->> 'promo_balance')::numeric, 0);
      END IF;
    ELSE
      RAISE EXCEPTION 'fn_ca_tally_balance_move is not configured for %', TG_TABLE_NAME;
  END CASE;

  /* A row that changes account (a seat changing table, a membership changing
     club) leaves one account and arrives in another; both sides are counted. */
  IF k_old IS NOT NULL AND k_new IS NOT NULL AND k_old = k_new THEN
    PERFORM public.fn_ca_ledger_tally_add(k_new, 'b', v_new - v_old);
  ELSE
    IF k_old IS NOT NULL THEN PERFORM public.fn_ca_ledger_tally_add(k_old, 'b', -v_old); END IF;
    IF k_new IS NOT NULL THEN PERFORM public.fn_ca_ledger_tally_add(k_new, 'b', v_new); END IF;
  END IF;
  RETURN NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_tally_store_move()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  o jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  n jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
BEGIN
  /* Feeds the same transaction tally as fn_ca_tally_balance_move, for the
     stores that function does not know. On club_members and clubs it counts
     ONLY the promo and insurance accounts: chip_balance, chip_treasury and
     chip_pool stay with the six-store trigger, so nothing is counted twice. */
  CASE TG_TABLE_NAME
    WHEN 'club_members' THEN
      PERFORM public.fn_ca_tally_pair(
        'promo_wallet:' || (o ->> 'user_id') || ':' || COALESCE(o ->> 'club_id','null'), (o ->> 'promo_balance')::numeric,
        'promo_wallet:' || (n ->> 'user_id') || ':' || COALESCE(n ->> 'club_id','null'), (n ->> 'promo_balance')::numeric);
    WHEN 'clubs' THEN
      PERFORM public.fn_ca_tally_pair(
        'promo_wallet:' || (o ->> 'id'), (o ->> 'promo_balance')::numeric,
        'promo_wallet:' || (n ->> 'id'), (n ->> 'promo_balance')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'insurance_bank:' || (o ->> 'id'), (o ->> 'insurance_balance')::numeric,
        'insurance_bank:' || (n ->> 'id'), (n ->> 'insurance_balance')::numeric);
    WHEN 'agents' THEN
      /* No column list on this trigger: sync_agent_wallet_columns moves
         agent_wallet_balance when a writer sets business_balance, and a
         column-specific trigger would not see that. */
      PERFORM public.fn_ca_tally_pair(
        'agent_wallet:' || (o ->> 'user_id') || ':' || COALESCE(o ->> 'club_id','null'), (o ->> 'agent_wallet_balance')::numeric,
        'agent_wallet:' || (n ->> 'user_id') || ':' || COALESCE(n ->> 'club_id','null'), (n ->> 'agent_wallet_balance')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'promo_wallet:' || (o ->> 'user_id') || ':' || COALESCE(o ->> 'club_id','null'), (o ->> 'promo_wallet_balance')::numeric,
        'promo_wallet:' || (n ->> 'user_id') || ':' || COALESCE(n ->> 'club_id','null'), (n ->> 'promo_wallet_balance')::numeric);
    WHEN 'club_wallets' THEN
      PERFORM public.fn_ca_tally_pair(
        'club_wallet:' || (o ->> 'club_id'), (o ->> 'chip_balance')::numeric,
        'club_wallet:' || (n ->> 'club_id'), (n ->> 'chip_balance')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'insurance_bank:' || (o ->> 'club_id'), (o ->> 'insurance_balance')::numeric,
        'insurance_bank:' || (n ->> 'club_id'), (n ->> 'insurance_balance')::numeric);
    WHEN 'spin_bonus_pools' THEN
      PERFORM public.fn_ca_tally_pair(
        'spin_reserve:' || (o ->> 'id'), (o ->> 'balance')::numeric,
        'spin_reserve:' || (n ->> 'id'), (n ->> 'balance')::numeric);
    WHEN 'tournament_escrow' THEN
      /* The event's liability is its escrow: prize + bounty + fee, exactly
         fn_ca_supply_snapshot's tournament_liability. A Diamond event's
         shadow is Diamonds in custody and is not counted. */
      PERFORM public.fn_ca_tally_pair(
        CASE WHEN o IS NOT NULL AND public.fn_ca_tournament_counts((o ->> 'tournament_id')::uuid)
             THEN 'tournament_liability:' || (o ->> 'tournament_id') END,
        COALESCE((o ->> 'prize_balance')::numeric, 0) + COALESCE((o ->> 'bounty_balance')::numeric, 0)
          + COALESCE((o ->> 'fee_balance')::numeric, 0),
        CASE WHEN n IS NOT NULL AND public.fn_ca_tournament_counts((n ->> 'tournament_id')::uuid)
             THEN 'tournament_liability:' || (n ->> 'tournament_id') END,
        COALESCE((n ->> 'prize_balance')::numeric, 0) + COALESCE((n ->> 'bounty_balance')::numeric, 0)
          + COALESCE((n ->> 'fee_balance')::numeric, 0));
    WHEN 'chip_escrow' THEN
      -- Cashout custody is separate from the outstanding tournament ticket float.
      PERFORM public.fn_ca_tally_pair(
        CASE WHEN o IS NOT NULL THEN 'cashout_escrow:' || (o ->> 'id') END,
        CASE WHEN o ->> 'released_at' IS NULL THEN COALESCE((o ->> 'amount')::numeric, 0) ELSE 0 END,
        CASE WHEN n IS NOT NULL THEN 'cashout_escrow:' || (n ->> 'id') END,
        CASE WHEN n ->> 'released_at' IS NULL THEN COALESCE((n ->> 'amount')::numeric, 0) ELSE 0 END);
    WHEN 'tournament_tickets' THEN
      /* fn_ca_ticket_escrow_float: an issued ticket's value is held in escrow
         until it is redeemed or cancelled. */
      PERFORM public.fn_ca_tally_pair(
        CASE WHEN o IS NOT NULL THEN 'ticket_escrow' END,
        CASE WHEN o ->> 'status' = 'issued' THEN COALESCE((o ->> 'value')::numeric, 0) ELSE 0 END,
        CASE WHEN n IS NOT NULL THEN 'ticket_escrow' END,
        CASE WHEN n ->> 'status' = 'issued' THEN COALESCE((n ->> 'value')::numeric, 0) ELSE 0 END);
    WHEN 'unions' THEN
      /* The legacy unions row: its autoledger journals into these accounts
         (trg_ca_autoledger on unions), so its balances are counted in them. */
      PERFORM public.fn_ca_tally_pair(
        'union_bank:' || (o ->> 'id'), (o ->> 'chip_balance')::numeric,
        'union_bank:' || (n ->> 'id'), (n ->> 'chip_balance')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'union_wallet:' || (o ->> 'id'), (o ->> 'rake_wallet')::numeric,
        'union_wallet:' || (n ->> 'id'), (n ->> 'rake_wallet')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'bbj_pool:' || (o ->> 'id'),
        COALESCE((o ->> 'main_bbj_balance')::numeric, 0) + COALESCE((o ->> 'backup_bbj_balance')::numeric, 0),
        'bbj_pool:' || (n ->> 'id'),
        COALESCE((n ->> 'main_bbj_balance')::numeric, 0) + COALESCE((n ->> 'backup_bbj_balance')::numeric, 0));
      PERFORM public.fn_ca_tally_pair(
        'promo_wallet:' || (o ->> 'id'), (o ->> 'promo_fund_balance')::numeric,
        'promo_wallet:' || (n ->> 'id'), (n ->> 'promo_fund_balance')::numeric);
      PERFORM public.fn_ca_tally_pair(
        'insurance_bank:' || (o ->> 'id'), (o ->> 'insurance_balance')::numeric,
        'insurance_bank:' || (n ->> 'id'), (n ->> 'insurance_balance')::numeric);
    WHEN 'club_opening_setups' THEN
      PERFORM public.fn_ca_tally_pair(
        'opening_setup:' || (o ->> 'club_id'), (o ->> 'leaderboard_seed_remaining')::numeric,
        'opening_setup:' || (n ->> 'club_id'), (n ->> 'leaderboard_seed_remaining')::numeric);
    ELSE
      RAISE EXCEPTION 'fn_ca_tally_store_move is not configured for %', TG_TABLE_NAME;
  END CASE;
  RETURN NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_tally_ledger_leg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  /* SETTLEMENT SUSPENSE IS NOT A COUNTERPARTY FOR A BALANCE (2026-10-02).
     Every leg with settlement_suspense on either side is counted, before the
     journal-only exemption below, under a key no store resolves to. The
     commit check refuses a transaction that wrote one and moved any covered
     balance; a journal-only correction moves none and still commits. */
  IF NEW.from_type = 'settlement_suspense' OR NEW.to_type = 'settlement_suspense' THEN
    PERFORM public.fn_ca_ledger_tally_add('settlement_suspense', 's', abs(NEW.amount));
  END IF;
  /* A journal-only restatement (CLAUDE.md 10.9 rule 3, fn_ca_post_correction)
     moves no balance by design and is outside every meter, including this one. */
  IF NEW.category = 'correction' AND NEW.metadata ->> 'posted_via' = 'fn_ca_post_correction' THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_ledger_tally_add(
    CASE WHEN NEW.to_type = 'escrow' AND NEW.category IN ('escrow_hold', 'escrow_release')
      THEN 'cashout_escrow:' || COALESCE(NEW.to_entity_id::text, 'null')
      ELSE public.fn_ca_ledger_tally_key(NEW.to_type, NEW.to_entity_id, NEW.club_id) END, 'l', NEW.amount);
  PERFORM public.fn_ca_ledger_tally_add(
    CASE WHEN NEW.from_type = 'escrow' AND NEW.category IN ('escrow_hold', 'escrow_release')
      THEN 'cashout_escrow:' || COALESCE(NEW.from_entity_id::text, 'null')
      ELSE public.fn_ca_ledger_tally_key(NEW.from_type, NEW.from_entity_id, NEW.club_id) END, 'l', -NEW.amount);
  RETURN NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_balance_has_its_ledger_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_ver text := NULLIF(current_setting('ca.ledger_tally_ver', true), '');
  v_checked text := NULLIF(current_setting('ca.ledger_tally_checked', true), '');
  v_mode text;
  t jsonb;
  r record;
  v_b numeric; v_l numeric;
  v_s numeric; v_moved text; v_moved_abs numeric;
BEGIN
  /* Deferred to commit. Every queued event re-enters here, so the tally is
     verified once per version: when nothing has been added since the last
     verification this is one setting read and out. A deferred trigger that
     writes money after us bumps the version and queues its own event, which
     verifies again, so the last word is always on the complete tally. */
  IF v_ver IS NULL OR v_ver = v_checked THEN
    RETURN NULL;
  END IF;

  t := COALESCE(NULLIF(current_setting('ca.ledger_tally', true), '')::jsonb, '{}'::jsonb);

  FOR r IN SELECT key, value FROM jsonb_each(t) LOOP
    v_b := round(COALESCE((r.value ->> 'b')::numeric, 0), 2);
    v_l := round(COALESCE((r.value ->> 'l')::numeric, 0), 2);
    IF v_b = v_l THEN
      CONTINUE;
    END IF;

    /* 2026-10-02: each store is judged by its own mode
       (ca_ledger_invariant_store_mode, keyed by the account-key prefix), so a
       store still being measured records a finding while a proven store
       refuses. A store with no row falls back to the one global row. */
    v_mode := COALESCE(
      (SELECT sm.mode FROM public.ca_ledger_invariant_store_mode sm WHERE sm.store = split_part(r.key, ':', 1)),
      (SELECT m.mode FROM public.ca_ledger_invariant_mode m LIMIT 1),
      'refuse');

    IF v_mode = 'refuse' THEN
      /* 20261002135708: the refusal rolls this transaction back, so it is
         recorded first on the recorder's own connection, which commits on
         its own. The recorder never raises and never changes the refusal. */
      BEGIN
        PERFORM public.fn_ca_ledger_refusal_record(jsonb_build_object(
          'kind',          'balance_moved_without_its_ledger_row',
          'account_key',   r.key,
          'store',         split_part(r.key, ':', 1),
          'balance_delta', v_b,
          'ledger_net',    v_l,
          'mode',          v_mode,
          'first_writer',  left(COALESCE(r.value ->> 'q', '(unknown statement)'), 1000),
          'message',       format('REFUSED: balance_moved_without_its_ledger_row account=%s balance_delta=%s ledger_net=%s', r.key, v_b, v_l)));
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
      RAISE EXCEPTION 'REFUSED: balance_moved_without_its_ledger_row account=% balance_delta=% ledger_net=%',
        r.key, v_b, v_l
        USING ERRCODE = '23514',
              DETAIL  = CASE
                          WHEN v_l = 0 THEN 'the balance column moved and no chip_ledger leg in this transaction accounts for it'
                          WHEN v_b = 0 THEN 'a chip_ledger leg names this account and its balance column did not move in this transaction'
                          ELSE 'the balance column and the chip_ledger legs in this transaction disagree on how much moved'
                        END || '; first written in this transaction by: ' || COALESCE(r.value ->> 'q', '(unknown statement)'),
              HINT    = 'Every chip movement is written by its door as balance + leg in one transaction. If the door stood the autoledger down (app.ledger_autoskip_<table>), its own leg must equal the delta and name the same user, club, union, pool, table, tournament or ticket float. Nothing is corrected here; the transaction is refused whole.';
    END IF;

    INSERT INTO public.ca_ledger_invariant_findings
      (txid, account_key, balance_delta, ledger_net, mode, actor_service, db_role, statement)
    VALUES
      (pg_current_xact_id(), r.key, v_b, v_l, v_mode,
       current_setting('application_name', true), current_user,
       COALESCE(r.value ->> 'q', left(current_query(), 300)))
    ON CONFLICT (txid, account_key) DO UPDATE
      SET balance_delta = EXCLUDED.balance_delta,
          ledger_net    = EXCLUDED.ledger_net,
          found_at      = EXCLUDED.found_at,
          statement     = EXCLUDED.statement;
    RAISE WARNING 'OBSERVED: balance_moved_without_its_ledger_row account=% balance_delta=% ledger_net=% (store mode observe; this transaction would be refused)',
      r.key, v_b, v_l;
  END LOOP;

  /* NO BALANCE MOVES AGAINST SETTLEMENT SUSPENSE (2026-10-02). Every store
     above can balance and the chips still come from nowhere: a journal
     trigger whose writer declared no counterparty posts the store's leg
     against settlement_suspense, which holds no balance and is outside the
     supply count. A transaction that wrote a suspense leg may not move any
     covered balance. A journal-only suspense correction moves none. */
  v_s := round(COALESCE((t -> 'settlement_suspense' ->> 's')::numeric, 0), 2);
  IF v_s <> 0 THEN
    SELECT string_agg(e.key || ' ' || round((e.value ->> 'b')::numeric, 2)::text, ', ' ORDER BY e.key),
           sum(abs(round((e.value ->> 'b')::numeric, 2)))
      INTO v_moved, v_moved_abs
      FROM jsonb_each(t) e
     WHERE e.key <> 'settlement_suspense'
       AND round(COALESCE((e.value ->> 'b')::numeric, 0), 2) <> 0;

    IF v_moved IS NOT NULL THEN
      v_mode := COALESCE(
        (SELECT sm.mode FROM public.ca_ledger_invariant_store_mode sm WHERE sm.store = 'settlement_suspense'),
        (SELECT m.mode FROM public.ca_ledger_invariant_mode m LIMIT 1),
        'refuse');

      IF v_mode = 'refuse' THEN
        /* 20261002135708: recorded first, outside the rollback. */
        BEGIN
          PERFORM public.fn_ca_ledger_refusal_record(jsonb_build_object(
            'kind',          'balance_moved_against_settlement_suspense',
            'account_key',   'settlement_suspense',
            'store',         'settlement_suspense',
            'balance_delta', v_moved_abs,
            'ledger_net',    v_s,
            'mode',          v_mode,
            'moved',         left(v_moved, 2000),
            'first_writer',  left(COALESCE(t -> 'settlement_suspense' ->> 'q', '(unknown statement)'), 1000),
            'message',       format('REFUSED: balance_moved_against_settlement_suspense suspense_legs=%s moved=%s', v_s, left(v_moved, 1500))));
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        RAISE EXCEPTION 'REFUSED: balance_moved_against_settlement_suspense suspense_legs=% moved=%',
          v_s, v_moved
          USING ERRCODE = '23514',
                DETAIL  = 'this transaction wrote a chip_ledger leg against settlement_suspense, which holds no balance and is outside the supply count, and moved a covered chip balance; the suspense leg was first written by: '
                          || COALESCE(t -> 'settlement_suspense' ->> 'q', '(unknown statement)'),
                HINT    = 'A door names where its chips come from and go to: app.ledger_counterparty (+ app.ledger_counterparty_entity) before the balance write, or app.ledger_autoskip_<table> and its own leg. An undeclared journal trigger falls to settlement_suspense, and that is what is refused here. A journal-only correction that moves no balance is not affected.';
      END IF;

      INSERT INTO public.ca_ledger_invariant_findings
        (txid, account_key, balance_delta, ledger_net, mode, actor_service, db_role, statement)
      VALUES
        (pg_current_xact_id(), 'settlement_suspense', v_moved_abs, v_s, v_mode,
         current_setting('application_name', true), current_user,
         left(COALESCE(t -> 'settlement_suspense' ->> 'q', left(current_query(), 300)) || ' | moved: ' || v_moved, 1000))
      ON CONFLICT (txid, account_key) DO UPDATE
        SET balance_delta = EXCLUDED.balance_delta,
            ledger_net    = EXCLUDED.ledger_net,
            found_at      = EXCLUDED.found_at,
            statement     = EXCLUDED.statement;
      RAISE WARNING 'OBSERVED: balance_moved_against_settlement_suspense suspense_legs=% moved=% (mode observe; this transaction would be refused)',
        v_s, v_moved;
    END IF;
  END IF;

  PERFORM set_config('ca.ledger_tally_checked', v_ver, true);
  RETURN NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_for_club(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_held text := COALESCE(current_setting('ca.club_lane', true), '');
  v_scope text;
  r record;
BEGIN
  /* THE CLUB LANE (20261118171613). A club operation (retirement, the
     welcome-package unwind, the heads-up fixture) fences that club and
     nothing else: G shared (the remaining global authorities still exclude
     it), F shared, the club's bank scope F(scope) exclusive (the 2026-09-17
     wallet order with this scope's finishes), C(club) exclusive (that club's
     cash hand commits hold it shared), then T exclusive for each of the
     club's live events in uuid order (their tables and authorities). */
  IF p_club IS NULL THEN
    RAISE EXCEPTION 'a club lane needs a club' USING ERRCODE = '22004';
  END IF;
  IF v_held <> '' AND v_held <> p_club::text THEN
    RAISE EXCEPTION 'club lane is held for club %, refused for %', v_held, p_club USING ERRCODE = '55000';
  END IF;
  IF COALESCE(current_setting('ca.finish_lane_tournament', true), '') <> '' THEN
    RAISE EXCEPTION 'a club lane cannot be taken inside an event lane' USING ERRCODE = '55000';
  END IF;
  SELECT COALESCE(c.union_id::text, c.id::text) INTO v_scope FROM public.clubs c WHERE c.id = p_club;
  v_scope := COALESCE(v_scope, p_club::text);
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0));
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-finish-lane:v1', 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-finish-lane:v1:scope:' || v_scope, 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:club-settlement-lane:v1:' || p_club::text, 0));
  FOR r IN
    SELECT t.id FROM public.tournaments t
     WHERE t.club_id = p_club
       AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY t.id::text
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ca:tournament-terminal-settlement:v1:' || r.id::text, 0));
  END LOOP;
  PERFORM set_config('ca.club_lane', p_club::text, true);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_for_finish(p_tournament_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_held text := COALESCE(current_setting('ca.finish_lane_tournament', true), '');
  v_held_scope text := COALESCE(current_setting('ca.finish_lane_scope', true), '');
  -- Unknown until the row proves it is a plain tournament: the whole lane.
  v_satellite boolean := true;
  v_scope text;
BEGIN
  -- Re-entry: this transaction already holds a finish lane. Every key below
  -- is already held by this backend, so nothing waits; a second tournament
  -- is refused, a transaction never holds two tournaments' lanes. (Inside a
  -- satellite finish or a sweep, F is held exclusively by this backend, so F
  -- shared is granted at once and no scope key is named.)
  IF v_held <> '' THEN
    IF p_tournament_id IS NOT NULL AND v_held <> p_tournament_id::text THEN
      RAISE EXCEPTION 'finish lane is held for tournament %, refused for %',
        v_held, p_tournament_id USING ERRCODE = '55000';
    END IF;
    PERFORM pg_advisory_xact_lock_shared(
      hashtextextended('ca:tournament-terminal-settlement:v1', 0));
    PERFORM pg_advisory_xact_lock_shared(
      hashtextextended('ca:tournament-finish-lane:v1', 0));
    IF v_held_scope <> '' THEN
      PERFORM pg_advisory_xact_lock(
        hashtextextended('ca:tournament-finish-lane:v1:scope:' || v_held_scope, 0));
    END IF;
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ca:tournament-terminal-settlement:v1:' || v_held, 0));
    RETURN;
  END IF;

  -- Resolve the tournament before any lock. variant, tournament_type and the
  -- satellite target are fixed for the life of the row, so reading them
  -- unlocked gives the answer reading them under the lane would. The bank
  -- scope is the host club's union, else the host club; the finish itself
  -- refuses (40001) if the club changes union before it holds the banks.
  IF p_tournament_id IS NOT NULL THEN
    SELECT (lower(COALESCE(t.variant::text, '')) = 'satellite'
            OR upper(COALESCE(t.tournament_type::text, '')) = 'SATELLITE'
            OR t.satellite_target_id IS NOT NULL
            OR t.satellite_target IS NOT NULL),
           COALESCE(c.union_id::text, t.club_id::text, '')
      INTO v_satellite, v_scope
      FROM public.tournaments t
      LEFT JOIN public.clubs c ON c.id = t.club_id
     WHERE t.id = p_tournament_id;
    IF NOT FOUND THEN
      v_satellite := true;
    END IF;
  END IF;

  -- A satellite finish writes the target tournament's rows, and an unknown
  -- tournament cannot be scoped: the whole lane, as it always was.
  IF v_satellite OR COALESCE(v_scope, '') = '' THEN
    PERFORM public.fn_ca_lock_settlement_lane_global();
    RETURN;
  END IF;

  -- G SHARED: waits for, and excludes, the rare global authorities (G
  -- exclusive) and nothing else.
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0));
  -- F SHARED: satellite finishes and sweeps hold F exclusively and still
  -- exclude every ordinary finish; ordinary finishes no longer exclude
  -- each other platform-wide.
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-finish-lane:v1', 0));
  -- F(scope) EXCLUSIVE: one finish at a time per bank scope, so finishes
  -- that share a club wallet, union bank, club treasury or the players'
  -- wallets in those clubs keep the order they had under F exclusive.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-finish-lane:v1:scope:' || v_scope, 0));
  -- T(id) EXCLUSIVE: this tournament's hands (T shared) and rolling
  -- authorities (T exclusive) wait for the finish, and the proof-of-
  -- authority guards read it as this backend's authority over the rows.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-terminal-settlement:v1:' || p_tournament_id::text, 0));
  -- The rest of this transaction re-enters this lane through
  -- fn_ca_lock_settlement_lane_global; transaction-local, gone at commit.
  PERFORM set_config('ca.finish_lane_scope', v_scope, true);
  PERFORM set_config('ca.finish_lane_tournament', p_tournament_id::text, true);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_lock_settlement_lane_global()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- 20261118171613: never a script's own lock. A top-level
  -- "SELECT fn_ca_lock_settlement_lane_global()" from a postgres session is
  -- a job holding every authority on the platform for its own transaction
  -- (the club-create certification did it six times on 2026-11-17); a
  -- script takes fn_ca_lock_settlement_lane_for_club or _for_event.
  IF session_user = 'postgres'
     AND current_query() ~* '^\s*select\s+(public\.)?fn_ca_lock_settlement_lane_global\s*\(\s*\)\s*;?\s*$' THEN
    RAISE EXCEPTION 'GLOBAL_LANE_IS_NOT_A_SCRIPT_LOCK: take fn_ca_lock_settlement_lane_for_club or fn_ca_lock_settlement_lane_for_event'
      USING ERRCODE = '42501';
  END IF;
  -- Inside a non-satellite finish (2026-09-17) this transaction already
  -- holds that finish's lane: G shared, F exclusive, T(id) exclusive. The
  -- finish body and the settle functions still call this helper; re-enter
  -- the lane that is held instead of requesting G exclusively, which would
  -- be an upgrade of a shared hold (2026-09-10: no upgrades, they deadlock).
  IF COALESCE(current_setting('ca.finish_lane_tournament', true), '') <> '' THEN
    PERFORM public.fn_ca_lock_settlement_lane_for_finish(NULL);
    RETURN;
  END IF;
  -- G then B. Terminal / rare authorities: serialised against every other
  -- authority AND against every hand settlement, as on 2026-09-09.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0));
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:hand-settlement-barrier:v1', 0));
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_union_join_removes_club_games()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blocking integer;
  v_tables jsonb;
  r record;
BEGIN
  IF NEW.club_id IS NULL OR NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
     AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id THEN
    RETURN NEW;
  END IF;

  -- Club events that cannot be removed without moving players' money.
  SELECT count(*) INTO v_blocking
    FROM public.tournaments t
   WHERE (t.club_id = NEW.club_id
          OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
     AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     AND (upper(coalesce(t.status, '')) IN ('RUNNING','STARTING','PAUSED','FINAL_TABLE','BREAK')
          OR EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id));
  IF v_blocking > 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club still has tournaments with players and cannot join a union yet.',
      DETAIL  = format('%s club tournament(s) are running or have entrants.', v_blocking),
      HINT    = 'Every club cash game and tournament is removed before a club joins a union. Let them finish or cancel them first.';
  END IF;

  UPDATE public.tournament_schedules
     SET active = false
   WHERE club_id = NEW.club_id AND active;

  -- Every not-started club event goes through the one cancellation authority,
  -- which writes the immutable receipt (none of these has an entrant).
  FOR r IN
    SELECT t.id FROM public.tournaments t
     WHERE (t.club_id = NEW.club_id
            OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
       AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     ORDER BY t.id
  LOOP
    BEGIN
      PERFORM set_config('app.managed_game_lifecycle', 'on', true);
      PERFORM public.atomic_cancel_tournament(r.id, NULL);
      PERFORM set_config('app.managed_game_lifecycle', '', true);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = 'check_violation',
        MESSAGE = 'A club tournament could not be removed, so the club cannot join a union yet.',
        DETAIL  = format('tournament %s: %s', r.id, SQLERRM),
        HINT    = 'Every club cash game and tournament is removed before a club joins a union. Cancel it first.';
    END;
  END LOOP;

  -- A must-move or Lightning game is a row of its own, and it opens a new table
  -- whenever it has none. Its tables used to be closed below while it stayed
  -- switched on, and the join was then refused for it. It is switched off first,
  -- as closing its last table by hand does.
  IF EXISTS (SELECT 1 FROM public.lightning_pool_session s
               JOIN public.cash_games g ON g.id = s.cluster_id
              WHERE g.club_id = NEW.club_id AND s.exited_at IS NULL) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club still has players in a Lightning game and cannot join a union yet.',
      HINT    = 'Let them leave the game first.';
  END IF;
  UPDATE public.cash_games
     SET enabled = false, state = 'dormant', closed_at = now(), updated_at = now()
   WHERE club_id = NEW.club_id AND (enabled OR state <> 'dormant');

  -- Closing tables marks them deleted: the sanctioned managed-game lifecycle
  -- door (fn_guard_managed_game_lifecycle), open for this step only.
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  v_tables := public.fn_union_close_club_tables_for_join(NEW.club_id);
  IF NOT coalesce((v_tables->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'Club cash games could not be closed before the union join: %', v_tables
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);

  RETURN NEW;
END
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.cancellation_lane(p_tournament_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
 g bigint := hashtextextended('ca:tournament-terminal-settlement:v1',0);
 f bigint := hashtextextended('ca:tournament-finish-lane:v1',0);
 b bigint := hashtextextended('ca:hand-settlement-barrier:v1',0);
 held text := COALESCE(current_setting('ca.finish_lane_tournament',true),'');
 scope text := COALESCE(current_setting('ca.finish_lane_scope',true),'');
 gx boolean; bx boolean; gs boolean; fx boolean; prior_t boolean;
BEGIN
 IF p_tournament_id IS NULL THEN
  RAISE EXCEPTION 'Tournament id is required' USING ERRCODE='22004';
 END IF;
 SELECT COALESCE(bool_or(k.key=g AND l.mode='ExclusiveLock'),false),
        COALESCE(bool_or(k.key=b AND l.mode='ExclusiveLock'),false),
        COALESCE(bool_or(k.key=g AND l.mode IN('ShareLock','ExclusiveLock')),false),
        COALESCE(bool_or(k.key=f AND l.mode='ExclusiveLock'),false)
 INTO gx,bx,gs,fx
 FROM pg_catalog.pg_locks l JOIN (VALUES(g),(b),(f)) k(key)
 ON l.classid=((k.key>>32)&4294967295)::oid AND l.objid=(k.key&4294967295)::oid
 WHERE l.pid=pg_backend_pid() AND l.locktype='advisory' AND l.objsubid=1
 AND l.database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) AND l.granted;
 -- A batch already holding the original G/B barrier keeps that authority.
 -- Do not manufacture a single-event marker for its multiple-event work.
 IF gx THEN
  IF NOT bx THEN RAISE EXCEPTION 'CANCELLATION_GLOBAL_AUTHORITY_INCOMPLETE' USING ERRCODE='55000'; END IF;
  RETURN;
 END IF;
 -- 20261118171613: inside a club lane (fn_ca_lock_settlement_lane_for_club:
 -- G shared, F shared, the club's bank scope and C(club) exclusive, every live
 -- event of the club exclusive) a cancellation of one of that club's events
 -- (the welcome unwind cancels its unused games) has its whole authority:
 -- the event's T is held or taken here without waiting.
 IF COALESCE(current_setting('ca.club_lane',true),'')<>'' AND held='' AND scope='' THEN
  IF NOT gs OR NOT EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=p_tournament_id
       AND t.club_id::text=current_setting('ca.club_lane',true))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('ca:tournament-terminal-settlement:v1:'||p_tournament_id::text,0)) THEN
   RAISE EXCEPTION 'CANCELLATION_CLUB_AUTHORITY_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN;
 END IF;
 -- A marker alone is never authority. Validate its existing global/event
 -- identity, reject bank scope, and require the already-held finish barrier.
 -- Only this existing sweep authority may retain its original shared G lane.
 IF held<>'' OR scope<>'' THEN
  -- 20261119053909: or this event's own finish lane (F shared, F(scope)
  -- exclusive), which a single-event cancellation takes below.
  IF NOT gs OR NOT (fx OR (scope<>'' AND EXISTS(SELECT 1 FROM pg_catalog.pg_locks l
       WHERE l.pid=pg_backend_pid() AND l.locktype='advisory' AND l.objsubid=1
       AND l.database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
       AND l.classid=((hashtextextended('ca:tournament-finish-lane:v1:scope:'||scope,0)>>32)&4294967295)::oid
       AND l.objid=(hashtextextended('ca:tournament-finish-lane:v1:scope:'||scope,0)&4294967295)::oid
       AND l.mode='ExclusiveLock' AND l.granted))) THEN
   RAISE EXCEPTION 'CANCELLATION_FINISH_AUTHORITY_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_locks l
   WHERE l.pid=pg_backend_pid() AND l.locktype='advisory' AND l.objsubid=1
   AND l.database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
   AND l.classid=((hashtextextended('ca:tournament-terminal-settlement:v1:'||held,0)>>32)&4294967295)::oid
   AND l.objid=(hashtextextended('ca:tournament-terminal-settlement:v1:'||held,0)&4294967295)::oid
   AND l.mode='ExclusiveLock' AND l.granted) INTO prior_t;
  IF held<>p_tournament_id::text OR NOT prior_t THEN
   RAISE EXCEPTION 'CANCELLATION_EVENT_AUTHORITY_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  RETURN;
 END IF;
 -- ONE EVENT'S CANCELLATION FENCES ONE EVENT (20261119053909, incident
 -- 075013fd lane E2). An operator or owner cancel, an abort settle or any
 -- other single-event cancellation of a plain event with a bank scope takes
 -- that event's own finish lane: G shared, F shared, F(scope) exclusive and
 -- T(id) exclusive, the 2026-09-17 wallet order of every finish. It pauses
 -- that event's tables only; no other event's table and no cash hand waits.
 -- Nested authorities re-enter it through the finish marker. A satellite
 -- (two events) or an id that is not a plain event keeps the platform try.
 IF EXISTS (SELECT 1 FROM public.tournaments t LEFT JOIN public.clubs c ON c.id=t.club_id
             WHERE t.id=p_tournament_id
               AND NOT (lower(COALESCE(t.variant::text,''))='satellite'
                     OR upper(COALESCE(t.tournament_type::text,''))='SATELLITE'
                     OR t.satellite_target_id IS NOT NULL OR t.satellite_target IS NOT NULL)
               AND COALESCE(c.union_id::text,t.club_id::text,'')<>'') THEN
  PERFORM public.fn_ca_lock_settlement_lane_for_finish(p_tournament_id);
  RETURN;
 END IF;
 -- Preserve the original complete financial exclusion. A try-lock never
 -- queues an exclusive global request ahead of subsequent hand readers.
 -- Busy callers receive an authoritative refusal before cancellation writes.
 IF NOT pg_try_advisory_xact_lock(g) THEN
  RAISE EXCEPTION 'CANCELLATION_GLOBAL_LANE_BUSY' USING ERRCODE='55P03';
 END IF;
 IF NOT pg_try_advisory_xact_lock(b) THEN
  RAISE EXCEPTION 'CANCELLATION_BARRIER_BUSY' USING ERRCODE='55P03';
 END IF;
 -- Do not change existing finish scope or manufacture event authority.
 -- Raising above rolls back this admission's partial locks with its caller.
END;
$function$
;
CREATE OR REPLACE FUNCTION public.fn_spin_owner_command(p_request_id uuid, p_club_id uuid, p_owner_id uuid, p_actor uuid, p_action text, p_seed_amount numeric DEFAULT NULL::numeric, p_offered_max_stake numeric DEFAULT NULL::numeric, p_source_wallet text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner uuid;
  v_union boolean;
  v_admin boolean;
  v_lead boolean;
  v_request jsonb;
  v_previous smarter_private.spin_owner_command_receipts%ROWTYPE;
  v_response jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'spin_owner_command_service_only' USING ERRCODE = '42501';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'spin_owner_command_requires_read_committed' USING ERRCODE = '25000';
  END IF;
  IF p_request_id IS NULL OR p_club_id IS NULL OR p_owner_id IS NULL OR p_actor IS NULL
     OR p_action IS NULL OR p_action NOT IN ('activate', 'deactivate') THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_identity' USING ERRCODE = '22023';
  END IF;
  IF p_action = 'activate' THEN
    IF p_seed_amount IS NULL OR p_seed_amount::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_seed_amount < 0 OR p_seed_amount <> trunc(p_seed_amount)
       OR p_offered_max_stake IS NULL
       OR p_offered_max_stake NOT IN (1, 2, 3, 5, 10, 20, 50, 100)
       OR p_source_wallet IS NULL THEN
      RAISE EXCEPTION 'spin_owner_command_invalid_activation' USING ERRCODE = '22023';
    END IF;
  ELSIF p_seed_amount IS NOT NULL OR p_offered_max_stake IS NOT NULL OR p_source_wallet IS NOT NULL THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_deactivation' USING ERRCODE = '22023';
  END IF;

  -- The actor/request pair is global across owners and actions. Reusing it
  -- with another payload is a conflict, never a fresh financial instruction.
  PERFORM pg_advisory_xact_lock(hashtextextended('spin-owner-command:' || p_actor::text || ':' || p_request_id::text, 0));
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'spin_owner_command_club_missing' USING ERRCODE = '22023'; END IF;
  v_owner := coalesce(v_club.union_id, v_club.id);
  SELECT v_club.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.unions WHERE id = v_owner) INTO v_union;
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role IN ('admin','superadmin')) INTO v_admin;
  SELECT EXISTS (SELECT 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor AND role = 'union_lead') INTO v_lead;
  IF v_owner IS DISTINCT FROM p_owner_id OR (v_admin OR (v_union AND v_lead) OR (NOT v_union AND v_club.owner_id = p_actor)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'spin_owner_command_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Existing financial owners lock the pool before the owner wallet. Keep
  -- that order, then pin the live club mapping and current permission rows.
  SELECT * INTO v_previous FROM smarter_private.spin_owner_command_receipts
    WHERE actor_id = p_actor AND request_id = p_request_id;
  IF NOT FOUND THEN
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'spin_owner_command_platform_frozen' USING ERRCODE = '55000';
    END IF;
    PERFORM public.fn_spin_reserve_pool(p_club_id);
  END IF;
  PERFORM 1 FROM public.spin_bonus_pools WHERE club_id = v_owner FOR UPDATE;
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE id = p_actor FOR SHARE;
  PERFORM 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor FOR SHARE;
  IF coalesce(v_club.union_id, v_club.id) IS DISTINCT FROM p_owner_id THEN
    RAISE EXCEPTION 'spin_owner_command_owner_changed' USING ERRCODE = '55000';
  END IF;
  SELECT v_club.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.unions WHERE id = v_owner) INTO v_union;
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role IN ('admin','superadmin')) INTO v_admin;
  SELECT EXISTS (SELECT 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor AND role = 'union_lead') INTO v_lead;
  IF (v_admin OR (v_union AND v_lead) OR (NOT v_union AND v_club.owner_id = p_actor)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'spin_owner_command_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'activate' AND NOT (
    (v_union AND p_source_wallet IN ('chip_balance','promo_wallet','rake_wallet','spin_reserve_wallet'))
    OR (NOT v_union AND p_source_wallet IN ('chip_treasury','promo_balance'))
  ) THEN RAISE EXCEPTION 'spin_owner_command_invalid_wallet' USING ERRCODE = '22023'; END IF;

  v_request := jsonb_build_object('club_id', p_club_id, 'owner_id', p_owner_id,
    'action', p_action, 'seed_amount', p_seed_amount,
    'offered_max_stake', p_offered_max_stake, 'source_wallet', p_source_wallet);
  SELECT * INTO v_previous FROM smarter_private.spin_owner_command_receipts
    WHERE actor_id = p_actor AND request_id = p_request_id;
  IF FOUND THEN
    IF v_previous.owner_id IS DISTINCT FROM p_owner_id OR v_previous.request IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'spin_owner_command_request_conflict' USING ERRCODE = '22023';
    END IF;
    RETURN v_previous.response;
  END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'spin_owner_command_platform_frozen' USING ERRCODE = '55000';
  END IF;
  IF p_action = 'activate' THEN
    v_response := public.fn_spin_activate(p_club_id, p_seed_amount, p_offered_max_stake, p_source_wallet, p_actor);
  ELSE
    v_response := public.fn_spin_deactivate(p_club_id, p_actor);
  END IF;
  IF jsonb_typeof(v_response) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_response->'ok') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_result' USING ERRCODE = '55000';
  END IF;
  INSERT INTO smarter_private.spin_owner_command_receipts(actor_id, request_id, owner_id, request, response)
    VALUES (p_actor, p_request_id, p_owner_id, v_request, v_response);
  RETURN v_response;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_funded_chip_return_journal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF NEW.from_type='promo_wallet' AND NEW.amount>0 AND COALESCE(NEW.status,'posted')='posted'
    AND (NEW.to_type IN('club_treasury','union_bank','credit_facility')
         OR (NEW.to_type='union_wallet' AND NEW.to_label IS NOT NULL AND NEW.to_label<>'union_wallets.promo_wallet')) THEN
  RAISE EXCEPTION 'Promo Chips Must Return To A Promo Wallet'
    USING ERRCODE='23514', HINT='promo_wallet_cannot_convert_to_non_promo';
 END IF;
 IF NEW.amount>0 AND NEW.category='refund' AND NEW.from_type=ANY(public.fn_ca_noncirculating_chip_stores()) AND NEW.to_type='player_wallet' THEN
  UPDATE public.ca_emergency_refund_provenance SET journal_id=NEW.id,state='consumed'
   WHERE asset='chips' AND refund_key=NEW.idempotency_key AND user_id=NEW.to_entity_id AND amount=NEW.amount AND state='planned';
 END IF;
 RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_spin_expire_unfilled(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_minutes integer;
  g record;
  v_current record;
  v_skipped integer := 0;
  res jsonb;
  v_expired integer := 0;
  v_failed integer := 0;
  v_refunded numeric := 0;
  v_ids jsonb := '[]'::jsonb;
BEGIN
  SELECT unfilled_timeout_minutes INTO v_minutes FROM public.spin_fill_policy LIMIT 1;
  v_minutes := COALESCE(v_minutes, 30);

  -- 0 (or a missing row) means the operator has switched the sweep off.
  IF v_minutes <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'disabled', true, 'expired', 0);
  END IF;

  -- THE FREEZE IS TOTAL (2026-11-21, H10): never vacate table_seats or refund
  -- unfilled Spins during a maintenance freeze (or when the freeze predicate is
  -- unreadable), whether invoked by the engine or an external cron.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RETURN jsonb_build_object(
      'ok', true,
      'platform_frozen', true,
      'expired', 0,
      'failed', 0,
      'skipped_raced', 0,
      'chips_refunded_estimate', 0,
      'timeout_minutes', v_minutes,
      'tournament_ids', '[]'::jsonb);
  END IF;

  FOR g IN
    SELECT t.id,
           t.buy_in_amount,
           (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id = s.table_id
             WHERE tb.tournament_id = t.id AND s.left_at IS NULL) AS live_seats
      FROM public.tournaments t
     WHERE t.variant = 'spin'
       AND t.status IN ('REGISTERING', 'ANNOUNCED')
       AND t.started_at IS NULL
       -- somebody has actually been waiting too long
       AND EXISTS (SELECT 1 FROM public.table_seats s
                     JOIN public.tables tb ON tb.id = s.table_id
                    WHERE tb.tournament_id = t.id
                      AND s.left_at IS NULL
                      AND s.joined_at < now() - make_interval(mins => v_minutes))
       -- and the game is NOT full: a full unstarted spin is about to deal.
       AND (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id = s.table_id
             WHERE tb.tournament_id = t.id AND s.left_at IS NULL)
           < COALESCE(t.max_players, 3)
     ORDER BY t.created_at
     LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  LOOP
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      EXIT;
    END IF;
    -- THE SWEEP TAKES ONE SPIN'S LANE AT A TIME (2026-09-17). This used to
    -- take the whole platform's lane (G and B exclusive) per candidate, so
    -- each pass drained every hand settlement behind it (68 waiters for six
    -- seconds at 11:52 UTC). It now takes the finish lane for THIS Spin - G
    -- shared, F exclusive, T(id) exclusive - in the candidate scan's order,
    -- and the cancellation's own global-lane call re-enters it. Still before
    -- any parent row lock, so an expiry holding the parent cannot deadlock
    -- with a terminal lane owner.
    PERFORM public.fn_ca_lock_settlement_lane_for_sweep_member(g.id);
    -- The scan is only a candidate list. A final join or launch may commit
    -- before cancellation reaches this parent. Busy parents belong to that
    -- work; the next sweep may reconsider them.
    -- @lifecycle-exclusive-lock: serializes 3 AM lobby-close cancellation against concurrent registration/start
  PERFORM 1 FROM public.tournaments t WHERE t.id=g.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      EXIT;
    END IF;
    -- Read in a new statement AFTER acquiring the parent, so seat subqueries
    -- cannot retain the candidate scan's earlier snapshot.
    SELECT t.status,t.variant,t.started_at,t.spin_multiplier,t.buy_in_amount,
           COALESCE(t.max_players,3) AS max_players,
           (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id=s.table_id
             WHERE tb.tournament_id=t.id AND s.left_at IS NULL) AS live_seats,
           EXISTS(SELECT 1 FROM public.table_seats s
              JOIN public.tables tb ON tb.id=s.table_id
             WHERE tb.tournament_id=t.id AND s.left_at IS NULL
               AND s.joined_at < now()-make_interval(mins=>v_minutes)) AS has_expired_waiter,
           EXISTS(SELECT 1 FROM public.spin_reserve_ledger l
             WHERE l.tournament_id=t.id AND l.kind='jackpot_draw')
             OR EXISTS(SELECT 1 FROM public.spin_draw_receipts r
               WHERE r.tournament_id=t.id) AS has_booked_draw
      INTO v_current FROM public.tournaments t WHERE t.id=g.id;
    -- A drawn Spin is never expired. tournaments.spin_multiplier has DEFAULT 0
    -- and the seat-first creator omits the column, so `IS NOT NULL` read every
    -- undrawn Spin as drawn and this sweep expired nothing since 2026-09-08.
    -- Every other reader uses COALESCE(...,0) > 0 (2026-09-10, C-stuck-spins D3).
    IF v_current.variant IS DISTINCT FROM 'spin'
       OR v_current.status NOT IN ('REGISTERING','ANNOUNCED')
       OR v_current.status IS NULL OR v_current.started_at IS NOT NULL
       OR v_current.live_seats >= v_current.max_players
       OR NOT v_current.has_expired_waiter
       OR COALESCE(v_current.spin_multiplier, 0) > 0 OR v_current.has_booked_draw THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    BEGIN
      res := public.atomic_cancel_tournament(g.id, NULL);
      v_expired := v_expired + 1;
      v_refunded := v_refunded + (COALESCE(v_current.buy_in_amount, 0) * COALESCE(v_current.live_seats, 0));
      v_ids := v_ids || to_jsonb(g.id::text);
    EXCEPTION WHEN OTHERS THEN
      -- Loud, never fatal: one stuck game must not stop the rest being freed.
      v_failed := v_failed + 1;
      RAISE WARNING 'fn_spin_expire_unfilled: could not cancel %: %', g.id, SQLERRM;
    END;
    -- The counter derives from the seats either way (see 20260830110000).
    PERFORM public.fn_sync_seat_first_player_count(g.id);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'expired', v_expired,
    'failed', v_failed,
    'skipped_raced', v_skipped,
    'chips_refunded_estimate', round(v_refunded, 2),
    'timeout_minutes', v_minutes,
    'tournament_ids', v_ids);
END;
$function$
;
