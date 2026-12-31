# THE YEAR BOUNDARY (January 4, 2027 payout). A disposable copy of the board, before anything is paid: ten raked hands on
# both sides of every instant that could split a week (the two Monday cutoffs, New Year in Chicago and in Los Angeles,
# which is the calendar the week is defined on, and in UTC). Each is its own power of two, so a sum names its hands.
settings_yb=q("SELECT unnest(setconfig) FROM pg_db_role_setting WHERE setrole=0 AND setdatabase=(SELECT oid FROM pg_database WHERE datname='postgres')").stdout.splitlines()
q("CREATE DATABASE year_boundary TEMPLATE postgres;\n"+''.join("ALTER DATABASE year_boundary SET %s=$cfg$%s$cfg$;\n"%tuple(s.split('=',1)) for s in settings_yb))
DB='year_boundary'
YB=[('2026-12-28T07:59:59.999999Z',20),('2026-12-28T08:00:00Z',40),('2026-12-31T23:59:59.999999Z',80),('2027-01-01T00:00:00Z',160),
    ('2027-01-01T05:59:59.999999Z',320),('2027-01-01T06:00:00Z',640),('2027-01-01T07:59:59.999999Z',1280),('2027-01-01T08:00:00Z',2560),
    ('2027-01-04T07:59:59.999999Z',5120),('2027-01-04T08:00:00Z',10240)]
IN=sum(r for _,r in YB[1:9]); PCT=0.10   # TQ's deal
clock('2027-01-04T08:00:30Z'); q("DELETE FROM public.accounting_period_recompute_requests WHERE false;"+''.join(f"SELECT rr.hand('T','TQ',{r},'{at}');" for at,r in YB))
assert one("SELECT string_agg(DISTINCT public.fn_union_week_start(earned_at)::text,',' ORDER BY public.fn_union_week_start(earned_at)::text) FROM public.accounting_cash_rake_sources")=='2026-12-21 08:00:00+00,2026-12-28 08:00:00+00,2027-01-04 08:00:00+00'
def yb_monday(day,first_minute=5):
    """One Monday: preparation until the books are ready, then the runner's own ticks until it answers NULL."""
    for m in range(1,60,4):
        for s in SHARDS:
            clock(f'{day}T09:{m:02d}:20Z'); rc,_,err=cron(s); assert rc==0,err
    out=[]
    for m in range(first_minute,first_minute+40):
        clock(f'{day}T10:{m:02d}:20Z'); rc,o,err=cron(RUNNER); assert rc==0,err
        if m>=first_minute+2 and not o: break
        if o: out.append(json.loads(o))
        if o and out[-1]['stage']=='rounds_waiting_for_preparation':
            for s in SHARDS: cron(s)
    return out
def yb_money(): return one("SELECT rr.digest()||':'||rr.money()")
WEEK="(SELECT COALESCE(sum(p.rake_generated),0)||'/'||COALESCE(sum(p.rakeback_amount),0)||'/'||count(*)||'/'||COALESCE(bool_and(p.status='paid'),false) FROM public.rakeback_periods p WHERE p.club_id=rr.u('T') AND p.user_id=rr.u('TQ') AND p.period_start=DATE '%s' AND p.period_end=DATE '%s')"
seq=yb_monday('2027-01-04'); stages=[j['stage'] for j in seq]
paid=[j for j in seq if j['stage']=='round_paid']; record.append({'year_boundary_stages':stages})
assert stages.count('weekly_payout_finalized')>=1 and all(j['scope']['period_end'][:10] in('2027-01-04','2026-12-28') for j in paid),stages
g=one("SELECT "+WEEK%('2026-12-28','2027-01-03')).split('/')
assert D2(g[0])==60+IN and D2(g[1])==round((60+IN)*PCT,2) and g[2:]==['1','true'],g
assert one("SELECT count(*) FROM public.rakeback_periods WHERE period_start>=DATE '2027-01-04'")=='0' or one("SELECT bool_and(status<>'paid') FROM public.rakeback_periods WHERE period_start>=DATE '2027-01-04'")=='t'
before=yb_money(); again=yb_monday('2027-01-04',45)
assert yb_money()==before and not [j for j in again if j['stage']=='round_paid'],('a second pass paid something',again)
case('year boundary: with hands one microsecond either side of both Monday cutoffs, of New Year in UTC, in Chicago and in Los Angeles, the week paid January 4 holds exactly the eight that belong to it, one period 2026-12-28 to 2027-01-03, paid once; a second full pass moves nothing',
  ok("(SELECT count(*)=count(DISTINCT idempotency_key) FROM public.chip_ledger) AND (SELECT count(*)=count(DISTINCT invoice_number) AND bool_and(invoice_number LIKE 'CA-2027-%') FROM public.settlement_invoices)","every journal key and every receipt number is used once, and receipts issued on January 4 carry 2027")
  +ok("(SELECT count(*)=1 AND min(year)=2027 FROM public.accounting_invoice_counters)","the 2027 receipt counter opened by itself")
  +ok("rr.money()=(SELECT sum(amount) FROM public.chip_ledger WHERE from_type='system_mint')","chips conserve")
  +ok("NOT EXISTS(SELECT 1 FROM public.chip_ledger WHERE from_type<>'system_mint' AND idempotency_key LIKE 'rakeback-cascade:%' AND idempotency_key NOT LIKE '%:2026-12-28:%' AND idempotency_key NOT LIKE '%:2026-12-21:%')","every funding key names the week by its first day, never by the day it was paid"))
clock('2027-01-10T18:00Z')
yb_monday('2027-01-11'); w=[one("SELECT "+WEEK%x).split('/') for x in(('2026-12-21','2026-12-27'),('2026-12-28','2027-01-03'),('2027-01-04','2027-01-10'))]; record.append({'year_boundary_weeks':w})
assert [D2(x[0]) for x in w][1:]==[60+IN,10240] and w[2][2:]==['1','true'],w
case('year boundary, the next Monday: the hand dealt at the January 4 cutoff is paid with the week of January 4, and nothing of the week before moves',
  ok("(SELECT count(*)=count(DISTINCT (rakeback_period_id)) FROM public.rakeback_period_payouts)","no period has two payouts")
  +ok("rr.money()=(SELECT sum(amount) FROM public.chip_ledger WHERE from_type='system_mint')","chips conserve over both weeks"))
DB='postgres'; q("DROP DATABASE year_boundary")
