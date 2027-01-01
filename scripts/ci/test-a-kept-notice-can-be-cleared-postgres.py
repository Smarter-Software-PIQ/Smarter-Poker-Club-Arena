"""Execute the kept-notice migration on disposable PostgreSQL 17.

A player clears notices through dismiss_personal_notifications as themselves,
under row level security. On the body it replaces, one accounting notice in the
batch fails the whole call; that is asserted first, so the proof cannot pass on
a schema where the fault could not happen.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261226024620_*.sql')).read_text()
FN = 'public.dismiss_personal_notifications(uuid[])'
cluster = Path(tempfile.mkdtemp(prefix='kn-'))
socket = cluster / 's'
socket.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(socket, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
started = False


def run(args, sql=None, check=True):
    return subprocess.run([str(x) for x in args], input=sql, text=True,
                          capture_output=True, check=check, timeout=60, env=env)


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


def q(sql):
    return psql(sql).stdout.strip()


def as_player(who, sql, check=True):
    return psql(f"SET request.jwt.claim.sub = '{who}'; SET ROLE authenticated; {sql}", check)


def seen(who):
    return set(as_player(who, 'SELECT id FROM public.personal_notifications;').stdout.split())


def clear(who, *ids):
    out = as_player(who, f"SELECT id FROM {FN.split('(')[0]}(ARRAY[{','.join(repr(i) for i in ids)}]::uuid[]);")
    return set(out.stdout.split())


def u(n):
    return f'00000000-0000-0000-0000-{n:012}'


ME, OTHER = u(1), u(2)
CHAT, INVOICE, PUSHED, JOIN, THEIRS = [u(n) for n in range(11, 16)]
try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    q(f"""CREATE SCHEMA auth;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
CREATE TABLE public.notifications(id uuid PRIMARY KEY, user_id uuid NOT NULL, type text, title text,
  data jsonb, read boolean DEFAULT false, is_read boolean DEFAULT false);
CREATE TABLE public.accounting_invoice_deliveries(invoice_id uuid,
  notification_id uuid NOT NULL REFERENCES public.notifications(id));
CREATE TABLE public.push_outbox(id int,
  accounting_notification_id uuid REFERENCES public.notifications(id));
CREATE TABLE public.sms_otp_send_log(outcome text,
  CONSTRAINT sms_otp_send_log_outcome_check CHECK (outcome = ANY (ARRAY['sent'::text,'failed'::text,'rate_limited'::text])));
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY v ON public.notifications FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY w ON public.notifications FOR UPDATE USING ((SELECT auth.uid()) = user_id);
CREATE POLICY d ON public.notifications FOR DELETE USING ((SELECT auth.uid()) = user_id);
CREATE VIEW public.personal_notifications WITH (security_invoker=true) AS SELECT * FROM public.notifications;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT SELECT, UPDATE, DELETE ON public.notifications TO authenticated, service_role;
GRANT SELECT ON public.personal_notifications TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.dismiss_personal_notifications(p_ids uuid[])
 RETURNS TABLE(id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if coalesce(cardinality(p_ids), 0) not between 1 and 100 then
    raise exception 'Expected 1 to 100 notification ids' using errcode = '22023';
  end if;
  return query
    update public.notifications as n
       set data = coalesce(n.data, '{{}}'::jsonb) || '{{"join_dismissed":true}}'::jsonb,
           read = true, is_read = true
     where n.id = any(p_ids) and n.user_id = (select auth.uid())
       and (n.type = 'member_joined' or (n.type = 'club_invite_joined'
            and (n.data->>'join_delivery' = 'true' or n.data->>'membership_status' in ('active','approved'))))
     returning n.id;
  return query
    delete from public.notifications as n
     where n.id = any(p_ids) and n.user_id = (select auth.uid())
       and (n.type = 'member_joined' or (n.type = 'club_invite_joined'
            and (n.data->>'join_delivery' = 'true' or n.data->>'membership_status' in ('active','approved')))) is not true
     returning n.id;
end;
$function$;
REVOKE ALL ON FUNCTION {FN} FROM PUBLIC;
GRANT EXECUTE ON FUNCTION {FN} TO authenticated, service_role;
INSERT INTO public.notifications(id,user_id,type,title,data) VALUES
 ('{CHAT}','{ME}','friend_accepted','x','{{}}'), ('{INVOICE}','{ME}','accounting_invoice','Invoice 7','{{"invoice_id":"7"}}'),
 ('{PUSHED}','{ME}','accounting_invoice','Invoice 8','{{"invoice_id":"8"}}'), ('{JOIN}','{ME}','member_joined','x','{{}}'),
 ('{THEIRS}','{OTHER}','accounting_invoice','Invoice 9','{{"invoice_id":"9"}}');
INSERT INTO public.accounting_invoice_deliveries VALUES ('{u(7)}','{INVOICE}'), ('{u(9)}','{THEIRS}');
INSERT INTO public.push_outbox VALUES (1,'{PUSHED}');""")

    # The body it replaces is the production body, and it fails on the batch.
    assert q(f"SELECT md5(pg_get_functiondef('{FN}'::regprocedure))") == '1d97eee7e5eac0fc0fe8b9b432255a80'
    old = as_player(ME, f"SELECT id FROM public.dismiss_personal_notifications(ARRAY['{CHAT}','{INVOICE}']::uuid[]);", False)
    assert old.returncode != 0 and 'violates foreign key' in old.stderr, old.stderr
    assert psql("INSERT INTO public.sms_otp_send_log VALUES ('voip_blocked');", False).returncode != 0

    q(MIGRATION)
    before = q(f"SELECT jsonb_agg(to_jsonb(n) - 'read' - 'is_read' ORDER BY n.id) FROM public.notifications n WHERE id IN ('{INVOICE}','{PUSHED}')")

    # Everything the player cleared leaves the list, in one call.
    assert clear(ME, CHAT, INVOICE, PUSHED, JOIN, THEIRS) == {CHAT, INVOICE, PUSHED, JOIN}
    assert seen(ME) == {JOIN}, seen(ME)  # a join card stays, marked, as before
    assert seen(OTHER) == {THEIRS}, "another player's notice is not theirs to clear"
    # The kept notices are still there, unchanged and read; the plain one is gone.
    assert q(f"SELECT jsonb_agg(to_jsonb(n) - 'read' - 'is_read' ORDER BY n.id) FROM public.notifications n WHERE id IN ('{INVOICE}','{PUSHED}')") == before
    assert q("SELECT count(*) FROM public.notifications WHERE user_id='%s' AND read AND is_read" % ME) == '3'
    assert q(f"SELECT count(*) FROM public.notifications WHERE id='{CHAT}'") == '0'
    # Clearing again is quiet, and nobody can hide another player's notice.
    assert clear(ME, INVOICE) == set()
    as_player(ME, f"INSERT INTO public.notification_dismissals(notification_id,user_id) VALUES ('{THEIRS}','{ME}');")
    refused = as_player(ME, f"INSERT INTO public.notification_dismissals(notification_id,user_id) VALUES ('{THEIRS}','{OTHER}');", False)
    assert refused.returncode != 0 and 'row-level security' in refused.stderr
    assert seen(OTHER) == {THEIRS}
    assert clear(OTHER, THEIRS) == {THEIRS} and seen(OTHER) == set()
    # A server read still finds what the invoice needs.
    assert q(f"SET ROLE service_role; SELECT count(*) FROM public.personal_notifications WHERE id='{INVOICE}'") == '1'
    q("INSERT INTO public.sms_otp_send_log VALUES ('voip_blocked');")
    assert psql("INSERT INTO public.sms_otp_send_log VALUES ('other');", False).returncode != 0
    print('PASS: a kept notice leaves its owner list, unchanged, and the rest of the batch is deleted')
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
