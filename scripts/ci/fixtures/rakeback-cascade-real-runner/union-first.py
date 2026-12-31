# THE UNION IS BOOKED FIRST, ON ITS OWN (the_weekly_payout_books_the_union_first). A disposable copy of the released board,
# one more union week, and one standalone club that is owed the same week and is NOT prepared. Production's runner as it was
# on 2026-12-30 (rebuilt from its own migrations, md5 asserted) holds the union for it; with the migration the union is
# booked alone at once, paid its three rounds and released, and only the club goes on waiting. Stand-in: the scope plan is
# the real one plus that club (this board has no standalone club of its own).
UNION_FIRST=next((R/'supabase/migrations').glob('*_the_weekly_payout_books_the_union_first*.sql'))
settings_uf=q("SELECT unnest(setconfig) FROM pg_db_role_setting WHERE setrole=0 AND setdatabase=(SELECT oid FROM pg_database WHERE datname='postgres')").stdout.splitlines()
q("CREATE DATABASE union_first TEMPLATE postgres;\n"+''.join("ALTER DATABASE union_first SET %s=$cfg$%s$cfg$;\n"%tuple(s.split('=',1)) for s in settings_uf))
DB='union_first'
clock('2026-11-22T19:00Z')
q("INSERT INTO public.union_settlement_floor(union_id,earliest_period_start,reason) VALUES(rr.u('U'),rr.we(),'opening week of the union first fixture');SELECT rr.hand('T','TQ',20,'2026-11-22T18:00Z');")
clock('2026-11-23T09:29Z')
# The runner's later migrations, in order (the two contract doors are loaded as prepared-plans.py loads them).
for version, name in [('20261020145326','admit_cash_atomic_contracts'),('20261026161532','admit_cash_funding_contracts')]:
    if one(f"SELECT EXISTS(SELECT FROM pg_proc WHERE proname='{name}')")=='t': continue
    original=next((R/'supabase/migrations').glob(version+'_*.sql')).read_text()
    q('SET check_function_bodies=off;'+original[original.index('CREATE FUNCTION smarter_private.'+name):].split('END $admit$;',1)[0]+'END $admit$;')
for version in ('20261116145019','20261116161800','20261116163408','20261116172800','20261117001201','20261117001202','20261117002140'):
    applied=q(next((R/'supabase/migrations').glob(version+'_*.sql')).read_text(),check=False)
    assert applied.returncode==0 or '_preimage_changed' in applied.stderr,(version,applied.stderr[:600])  # already on this board
RUNNER_SIG="'smarter_private.weekly_payout_next_round()'::regprocedure"
q("CREATE TABLE IF NOT EXISTS public.operational_alert_events(id bigserial,source text,event_key text,status text,payload jsonb);")
for m in (30,34,38,42):
    clock(f'2026-11-23T09:{m}Z')
    for s in SHARDS:
        rc,_,err=cron(s); assert rc==0,err
# 20261130132634 edits three functions; only its edit of the runner belongs here.
at_reset=next((R/'supabase/migrations').glob('20261130132634_*.sql')).read_text()
at_reset=re.sub(r"FOR i IN 1 ?\.\. ?[^\n]*LOOP","FOR i IN 2..2 LOOP",at_reset,count=1)
q(at_reset)
assert one(f"SELECT md5(pg_get_functiondef({RUNNER_SIG}))")=='28641b9af424d7d35e306c6adae1a64a',one(f"SELECT md5(pg_get_functiondef({RUNNER_SIG}))")
q("""ALTER FUNCTION smarter_private.weekly_payout_scope_plan(timestamptz,timestamptz) RENAME TO weekly_payout_scope_plan_real;
CREATE FUNCTION smarter_private.weekly_payout_scope_plan(p_end timestamptz,p_now timestamptz) RETURNS jsonb LANGUAGE sql AS $s$
 SELECT smarter_private.weekly_payout_scope_plan_real(p_end,p_now)||jsonb_build_array(jsonb_build_object('kind','club','id',rr.u('X'),'period_start',public.fn_union_prev_week_start(p_end),'period_end',p_end))$s$;""")
def runner_probe(at):
    clock(at); return json.loads(q("BEGIN; SET LOCAL statement_timeout='1500s'; SELECT smarter_private.weekly_payout_next_round(); ROLLBACK;").stdout.strip())
held=runner_probe('2026-11-23T10:05:10Z'); late_before=runner_probe('2026-11-23T10:46Z')
assert held['stage']=='rounds_waiting_for_preparation' and [s['kind'] for s in held['ready']]==['union'] and [w['scope']['kind'] for w in held['waiting']]==['club'],held
acl=f"SELECT proowner::text||COALESCE(proacl::text,'')||prosecdef||COALESCE(proconfig::text,'') FROM pg_proc WHERE oid={RUNNER_SIG}"
acl0=one(acl); uf=UNION_FIRST.read_text()
refused=q(uf,check=False); assert refused.returncode and 'UNION_FIRST_ON_PAYOUT_DAY' in refused.stderr,refused.stderr
clock('2026-11-23T09:45Z'); q(uf); assert one(acl)==acl0
assert one('SELECT '+re.search(r'^-- @live-proof: (.*)$',uf,re.M)[1])=='t'
again=q(uf,check=False); assert again.returncode and 'UNION_FIRST_PREIMAGE' in again.stderr,again.stderr
case('one unready standalone club held the whole union out of its 4:05 booking; the migration installs once on production\'s exact runner, keeps its owner and grants, and refuses a second install')
late_after=runner_probe('2026-11-23T10:46Z')
assert late_before['stage']==late_after['stage']=='rounds_booked' and late_before['scopes']==late_after['scopes'],(late_before,late_after)
opening=one("SELECT count(*) FROM public.rakeback_period_payouts"); seen=[]
for m in range(5,13):
    clock(f'2026-11-23T10:{m:02d}:10Z'); rc,o,err=cron(RUNNER); assert rc==0,err
    seen.append(json.loads(o) if o else None)
    if m==9: paid_by=one("SELECT rr.money()::text||'|'||(SELECT count(*) FROM public.chip_ledger)")
assert [x and x['stage'] for x in seen]==['rounds_booked','round_paid','round_paid','round_paid','weekly_payout_finalized']+['rounds_waiting_for_preparation']*3,[x and x['stage'] for x in seen]
assert [s['kind'] for s in seen[0]['scopes']]==['union'] and all([s['kind'] for s in x['owed']]==['club'] for x in seen[5:]),seen
assert one("SELECT rr.money()::text||'|'||(SELECT count(*) FROM public.chip_ledger)")==paid_by
case('with the migration the union is booked alone in its first minute, pays rounds 1, 2 and 3 and is released five ticks later; then only the club waits, nothing moves, and from 45 minutes past the payout time the booking is the one it always was',
  ok(f"(SELECT count(*)={int(opening)}+1 FROM public.rakeback_period_payouts) AND (SELECT sum(p.payout_amount)=2.00 FROM public.rakeback_period_payouts p JOIN public.rakeback_periods rp ON rp.id=p.rakeback_period_id WHERE rp.period_start=DATE '2026-11-16')","the new week is paid once")
  +ok("(SELECT count(*)=1 FROM smarter_private.weekly_payout_financial_receipts WHERE scope_id=rr.u('U') AND period_end=rr.we()+interval '7 days')","one financial receipt for the union's week"))
DB='postgres'; q("DROP DATABASE union_first")
