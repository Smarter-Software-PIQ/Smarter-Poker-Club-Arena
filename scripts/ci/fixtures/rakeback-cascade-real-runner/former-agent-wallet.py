# 20270102111433: AG earned commission all week and was made a player after the week closed, before the payout.
# Branched after round 1; rounds 2 and 3 pay as usual. Production's own finalize and ticket bodies (read 2027-01-02)
# are loaded first, so both faults are shown on them before the migration is installed whole from disk.
# STAND-INS, each marked: the promo custody call (proved on the owner's own wallet sends) records that it was asked,
# the promo exit check (newer than this fixture) does nothing, and the session check answers true. All three are
# production's own in scripts/dev/rehearsals/former_agents_hold_their_own_chips_again_in_five.verify.sql. The ticket and its issue receipt are seeded; its cancel is real.
settings = q("SELECT unnest(setconfig) FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) AND setrole=0").stdout.splitlines()
q("CREATE DATABASE former_agent TEMPLATE postgres")
try:
    for setting in settings:
        name, value = setting.split('=', 1)
        q("ALTER DATABASE former_agent SET " + name + " TO " + (value if name=='search_path' else "$v$"+value+"$v$"))
    DB = 'former_agent'
    q("""
      BEGIN;
      UPDATE public.club_members SET agent_id=rr.u('SA') WHERE club_id=rr.u('T') AND agent_id=rr.u('AG');
      UPDATE public.agents SET parent_agent_id=(SELECT id FROM public.agents WHERE user_id=rr.u('SA')) WHERE club_id=rr.u('T') AND user_id=rr.u('SUB');
      UPDATE public.club_members SET role='player',agent_id=rr.u('T.owner') WHERE club_id=rr.u('T') AND user_id=rr.u('AG');
      UPDATE public.agents SET status='suspended',parent_agent_id=NULL WHERE club_id=rr.u('T') AND user_id=rr.u('AG');
      COMMIT;""")
    for want in (2,3):
        rc,out,err = cron(RUNNER); assert rc==0 and json.loads(out).get('round')==want,(want,out,err)
    left = one("SELECT rr.wallet('T','AG')"); had = one("SELECT rr.chips('T','AG')")
    assert D2(left)>0 and one("SELECT COALESCE(sum(remaining),0)=0 FROM smarter_private.weekly_payout_wallet_reserves")=='t',(left,had)
    now = json.loads((F/'former-agent-wallet.json').read_text())
    q('SET check_function_bodies=off;'+now['smarter_private.weekly_payout_finalize(uuid)']+';'+now['public.fn_cancel_tournament_ticket(uuid)']+""";
      REVOKE ALL ON FUNCTION public.fn_cancel_tournament_ticket(uuid) FROM PUBLIC;
      CREATE TABLE rr.promo_asked(leg uuid,held numeric);
      CREATE FUNCTION public.fn_ca_promo_move_owned_wallet(uuid,numeric) RETURNS numeric LANGUAGE sql AS 'INSERT INTO rr.promo_asked VALUES($1,$2);SELECT 0::numeric';
      CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION rr.nothing() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL;END';
      CREATE CONSTRAINT TRIGGER zz_ca_agent_promo_exit AFTER INSERT ON public.chip_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rr.nothing();""")
    STEP = "SELECT set_config('statement_timeout','1500s',true),set_config('lock_timeout','30s',true);"+ok("smarter_private.weekly_payout_next_round()->>'stage'='weekly_payout_finalized'","the run finalizes")
    NOTICE = "(SELECT message FROM public.notifications WHERE type='rakeback_received' AND user_id=rr.u('%s') AND data->>'kind'='agent')"
    TICKET = """
      INSERT INTO public.tournament_tickets(id,club_id,holder_id,issued_by,value,status) VALUES(rr.u('tk'),rr.u('T'),rr.u('TP'),rr.u('AG'),1,'issued');
      INSERT INTO public.chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata) VALUES(rr.u('T'),rr.u('AG'),rr.u('TP'),1,'tournament_ticket_issue',
        jsonb_build_object('ticket_id',rr.u('tk'),'funding_source','agent_wallet','escrow_entity_id',rr.u('tk')));
      SELECT set_config('request.jwt.claims',jsonb_build_object('sub',rr.u('AG'),'role','authenticated')::text,true);
      SELECT rr.ok((public.fn_cancel_tournament_ticket(rr.u('tk'))->>'refund_wallet')='%s','the refund goes to the wallet named');
      SELECT set_config('request.jwt.claims','',true);
    """
    # Before: the chips stay in a wallet AG can no longer open, and the notice sends AG to it.
    q('BEGIN;'+STEP+ok(f"rr.wallet('T','AG')={left} AND rr.chips('T','AG')={had}","the fault: the pay stays in the agent wallet")
      +ok(NOTICE%'AG'+" LIKE '%your agent wallet.'","the fault: the notice names a wallet AG does not have")+'ROLLBACK;')
    q('BEGIN;'+TICKET%'agent_wallet'+ok(f"rr.wallet('T','AG')={left}+1","the fault: the refund is stranded too")+'ROLLBACK;')

    migration = next((R/'supabase/migrations').glob('20270102111433_*.sql')).read_text()
    q(migration)
    proofs = [l.split(': ',1)[1] for l in migration.splitlines() if l.startswith('-- @live-proof: ')]
    assert len(proofs)==3 and all(one('SELECT '+p)=='t' for p in proofs),'a live proof is false after install'
    again = q(migration,check=False); assert again.returncode and 'already exists' in again.stderr,again.stderr

    MOVE = "smarter_private.former_agent_wallet_to_player(rr.u('T'),rr.u('%s'),'k','Moved')"
    # Chips reserved for another week's players stay; an agent, a member who left and a stranger move nothing.
    q("BEGIN;INSERT INTO smarter_private.weekly_payout_wallet_reserves SELECT (jsonb_populate_record(w,jsonb_build_object('period_id',gen_random_uuid(),"
      "'user_id',rr.u('AG'),'club_id',rr.u('T'),'reserved',1,'remaining',1,'released_at',NULL))).* FROM smarter_private.weekly_payout_wallet_reserves w LIMIT 1;"
      +ok(MOVE%'AG'+f"={left}-1","all but the reserved chip moves")+ok(MOVE%'AG'+"=0","the same occasion never moves twice")
      +ok("rr.wallet('T','AG')=1","the reserved chip stays")+ok(MOVE%'SA'+"=0","an agent keeps an agent wallet")+'ROLLBACK;')
    # One person's move raises: everybody else is paid, the run finishes, those chips stay and one finding is filed.
    # Raised at once, and by the ledger check that waits for the commit. SA is made a player too, and is moved.
    BOTH = "UPDATE public.club_members SET role='player',agent_id=rr.u('T.owner') WHERE club_id=rr.u('T') AND user_id=rr.u('SA');UPDATE public.agents SET status='suspended' WHERE club_id=rr.u('T') AND user_id=rr.u('SA');"
    sa_left = one("SELECT rr.wallet('T','SA')"); sa_had = one("SELECT rr.chips('T','SA')"); assert D2(sa_left)>0
    FAULTS = {'at once': ("RAISE EXCEPTION 'fixture_refused';",'fixture_refused'),
      'at the commit': ("PERFORM set_config('app.ledger_autoskip_agents','1',true);UPDATE public.agents SET promo_wallet_balance=promo_wallet_balance+1 WHERE club_id=rr.u('T') AND user_id=rr.u('AG');PERFORM set_config('app.ledger_autoskip_agents','',true);",'balance_moved_without_its_ledger_row')}
    for when,(fault,says) in FAULTS.items():
        q('BEGIN;'+BOTH+f"CREATE FUNCTION rr.fault() RETURNS trigger LANGUAGE plpgsql AS $f$BEGIN {fault} RETURN NEW;END$f$;"
          "CREATE TRIGGER rr_fault AFTER INSERT ON public.chip_transactions FOR EACH ROW WHEN (NEW.to_user_id=rr.u('AG')) EXECUTE FUNCTION rr.fault();"
          +"CREATE TEMP TABLE was ON COMMIT DROP AS SELECT rr.money() m;"+STEP
          +ok(f"rr.wallet('T','AG')={left} AND rr.chips('T','AG')={had} AND (SELECT promo_wallet_balance FROM public.agents WHERE user_id=rr.u('AG'))=0","the chips of the one that failed are where they were")
          +ok("NOT EXISTS(SELECT 1 FROM public.chip_ledger WHERE idempotency_key LIKE 'former-agent-wallet:%' AND to_entity_id=rr.u('AG')) AND NOT EXISTS(SELECT 1 FROM public.chip_transactions WHERE metadata->>'former_agent'='true' AND to_user_id=rr.u('AG'))","nothing of that move is left")
          +ok(f"rr.wallet('T','SA')=0 AND rr.chips('T','SA')={sa_had}::numeric+{sa_left}","the other former agent was moved")
          +ok(f"(SELECT count(*)=1 AND max(discrepancy_amount)={left} AND bool_and(severity='critical' AND classification='settlement_error' AND metadata->'rows'->0->>'user_id'=rr.u('AG')::text AND metadata->'rows'->0->>'error' LIKE '%{says}%') FROM public.ca_drift_incidents WHERE source='weekly-close:former_agent_wallet')","one finding, with the person, the chips and the reason")
          +ok("(SELECT count(*)=0 FROM public.ca_incident_file_failures WHERE source='weekly-close:former_agent_wallet')","the door took it")
          +ok(NOTICE%'AG'+" LIKE '%your agent wallet. It will reach your player wallet after a check.'","the notice says where the chips are")
          +ok("rr.money()=(SELECT m FROM was)","no chip made or lost")
          +"SET CONSTRAINTS ALL IMMEDIATE;CREATE TEMP TABLE d ON COMMIT DROP AS SELECT rr.digest() x;"
          +"SELECT smarter_private.weekly_payout_finalize((SELECT run_id FROM public.weekly_accounting_payout_pauses WHERE phase='released' ORDER BY period_start DESC LIMIT 1));"
          +ok("rr.digest()=(SELECT x FROM d) AND (SELECT count(*)=1 AND max(occurrences)=1 FROM public.ca_drift_incidents WHERE source='weekly-close:former_agent_wallet')","a second finalize of the run moves and files nothing")
          +'ROLLBACK;')
    case('former agent: one move that raises, at once or at the commit, leaves those chips where they are and files one finding; everybody else is paid, the run finishes, and a second finalize does nothing')
    money = one('SELECT rr.money()'); sa = one("SELECT rr.wallet('T','SA')"); sa_chips = one("SELECT rr.chips('T','SA')")
    rc,out,err = cron(RUNNER); assert rc==0 and json.loads(out)['stage']=='weekly_payout_finalized',(out,err)
    case('former agent: made a player between the week and its payout, paid through rounds 2 and 3 in the agent wallet, and what is left reaches the player wallet when the run finalizes; an agent keeps theirs',
         ok(f"rr.wallet('T','AG')=0 AND rr.chips('T','AG')={had}::numeric+{left}","the exact rest moved")
        +ok(f"(SELECT count(*)=1 AND sum(amount)={left} FROM public.chip_ledger WHERE idempotency_key LIKE 'former-agent-wallet:week:%' AND category='agent_send' AND from_type='agent_wallet' AND to_type='player_wallet' AND from_entity_id=rr.u('AG') AND to_entity_id=rr.u('AG'))","one ledger leg")
        +ok(f"(SELECT count(*)=1 FROM public.chip_transactions WHERE metadata->>'former_agent'='true' AND amount={left} AND to_user_id=rr.u('AG') AND reversible_until IS NULL)","one receipt nobody can claim back")
        +ok(f"(SELECT count(*)=1 AND max(held)={left} FROM rr.promo_asked)","promo custody was asked once, with the balance before")
        +ok(NOTICE%'AG'+" LIKE '%was added to your wallet.'","the notice names the wallet AG has")
        +ok(f"rr.money()={money} AND rr.wallet('T','SA')={sa} AND rr.chips('T','SA')={sa_chips}","no chip made or lost, and the agent above is untouched")
        +ok(NOTICE%'SA'+" LIKE '%your agent wallet.'","an agent's notice is as before"))
    digest = one('SELECT rr.digest()'); q("SELECT smarter_private.weekly_payout_finalize((SELECT run_id FROM public.weekly_accounting_payout_pauses WHERE phase='released' ORDER BY period_start DESC LIMIT 1));")
    assert one('SELECT rr.digest()')==digest and one("SELECT count(*) FROM public.ca_drift_incidents WHERE source='weekly-close:former_agent_wallet'")=='0','a second finalize moved or filed something'
    q('BEGIN;'+TICKET%'player_wallet'+ok(f"rr.wallet('T','AG')=0 AND rr.chips('T','AG')={had}::numeric+{left}+1","a cancelled ticket comes back to the player wallet")
      +'ROLLBACK;')
    case('former agent: a ticket issued from the agent wallet and cancelled after the role change is refunded to the player wallet')
finally:
    DB = 'postgres'
    q("DROP DATABASE former_agent")
