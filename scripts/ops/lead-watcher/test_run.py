"""Regression suite for lead_watcher.py against stand-ins for Meta and the mail server."""
import email, email.policy, re, shutil
import importlib.util, json, os, socketserver, sqlite3, subprocess, sys, tempfile, threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

HERE = Path(__file__).resolve().parent
TOKEN = "EAA" + "x" * 120
PERMS = ["ads_management", "leads_retrieval", "pages_manage_ads", "pages_manage_metadata", "pages_read_engagement", "pages_show_list"]
DNS_OK = {"smarter.poker": ['"v=spf1 include:spf.privateemail.com ~all"', '"google-site-verification=abc"'],
          "_dmarc.smarter.poker": ['"v=DMARC1; p=reject; adkim=r; aspf=r; pct=100"'],
          "default._domainkey.smarter.poker": ['"v=DKIM1;k=rsa;p=' + "M" * 392 + '"']}
S = {"db": None, "inbox": [], "imap_cmds": [], "imap_pw": "pw", "mode": "ok", "leads": [], "forms": {}, "badforms": [], "tests": [], "gets": 0, "writes": [], "next_id": 9000, "mail": [], "perms": list(PERMS), "dns": dict(DNS_OK), "insights": {}, "prefill_calls": 0}


def parts(raw):
    m = email.message_from_string(raw, policy=email.policy.default)
    plain = m.get_body(("plain",)).get_content()
    hb = m.get_body(("html",)); html = hb.get_content() if hb else ""
    imgs = [p for p in m.walk() if p.get_content_type() == "image/png"]
    return m, plain, html, imgs


def all_title_case(text):
    bad = [w for w in text.split() if "://" not in w and "@" not in w and w[0].isalpha() and not w[0].isupper()]
    return bad


RECENT_UTC = datetime.now(timezone.utc) - timedelta(hours=3)
RECENT_HOUR_PREFIX = RECENT_UTC.strftime("%Y-%m-%dT%H")


def lead(i, name, email=None, ad="Lightning Ad 1"):
    d = {"id": str(i), "created_time": f"{RECENT_HOUR_PREFIX}:{i % 60:02d}:05+0000", "form_id": "1049630888175929",
         "field_data": [{"name": "full_name", "values": [name]},
                        {"name": "email", "values": [email or f"player{i}@gmail.com"]},
                        {"name": "phone_number", "values": ["+15555550100"]}]}
    if ad:
        d.update(ad_id="900", ad_name=ad)
    return d


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def reply(self, code, obj):
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps(obj).encode())

    def do_GET(self):
        S["gets"] += 1
        path = urlparse(self.path).path
        if S["mode"] == "expired":
            return self.reply(400, {"error": {"code": 190, "message": "Error validating access token: Session has expired"}})
        if S["mode"] == "appblocked":
            return self.reply(400, {"error": {"code": 200, "error_subcode": 5258005, "message": "API access blocked."}})
        if path.endswith("/signup-health-ok"):
            return self.reply(200, {"ok": True})
        if path.endswith("/signup-health-bad"):
            return self.reply(500, {"ok": False})
        if path.endswith("/insights"):
            aid = path.split("/")[-2]
            return self.reply(200, {"data": S["insights"].get(aid, [])})
        if path.endswith("/doh"):
            name = parse_qs(urlparse(self.path).query)["name"][0]
            return self.reply(200, {"Status": 0, "Answer": [{"data": d} for d in S["dns"].get(name, [])]})
        if path.endswith("/me/permissions"):
            return self.reply(200, {"data": [{"permission": p, "status": "granted"} for p in S["perms"]]})
        if path.endswith("/me/accounts"):
            return self.reply(200, {"data": [{"id": "1426450423895828", "access_token": "PAGE"}]})
        if path.endswith("/test_leads"):
            return self.reply(200, {"data": S["tests"]})
        if path.endswith("/leadgen_forms"):
            if "61596956500163" in path:
                return self.reply(400, {"error": {"code": 100, "message": "nonexisting field (leadgen_forms)"}})
            if "list" in S["badforms"]:
                return self.reply(400, {"error": {"code": 200, "message": "no access to forms"}})
            return self.reply(200, {"data": [{"id": i, "name": "Form " + i, "status": "ACTIVE"}
                                             for i in ["1049630888175929", *S["forms"]]]})
        fid = path.split("/")[-2]
        if path.endswith("/leads") and fid in S["badforms"]:
            return self.reply(400, {"error": {"code": 200, "message": "form refused"}})
        if path.endswith("/leads") and fid in S["forms"]:
            return self.reply(200, {"data": S["forms"][fid]})
        if path.endswith("/leads"):
            return self.reply(200, {"data": S["leads"]})
        if path.endswith("/1049630888175929"):
            return self.reply(200, {"id": "1049630888175929", "name": "Smarter Poker Signup Lead Form", "status": "ACTIVE"})
        lid = path.rsplit("/", 1)[-1]
        for l in S["leads"] + S["tests"]:
            if l["id"] == lid:
                return self.reply(200, l)
        self.reply(404, {})

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/internal/lead-prefill-link":
            if self.headers.get("x-lead-key") != SYNC_KEY:
                return self.reply(401, {"error": "unauthorized"})
            S["prefill_calls"] += 1
            b = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            code = b.get("inviteCode") or "ZG9YGMZ"
            return self.reply(200, {"ok": True, "url": f"https://smarter.poker/i/{code}?p=ENC_TOKEN_{S['prefill_calls']}"})
        if path == "/functions/v1/lead-capture":
            b = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            act = b.pop("action")
            fn = {
                "upsert": "fn_lead_capture_upsert",
                "unsubscribe": "fn_lead_capture_unsubscribe",
                "stats": "fn_lead_capture_stats",
                "welcome_claim": "fn_lead_capture_welcome_claim",
                "welcome_unclaim": "fn_lead_capture_welcome_unclaim",
                "bounce": "fn_lead_capture_bounce",
                "day_status": "fn_lead_capture_day_status",
                "followup_due": "fn_lead_capture_followup_due",
                "followup_mark": "fn_lead_capture_followup_mark",
                "record_reply": "fn_lead_capture_record_reply",
            }.get(act, "?")
            args = {"p_" + k: v for k, v in b.items()}
            args["p_key"] = self.headers.get("x-lead-key")
            return self.rpc(fn, args)
        S["writes"].append(("POST", path))
        if not path.endswith("/1049630888175929/test_leads"):
            return self.reply(400, {})
        body = parse_qs(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode())
        S["next_id"] += 1
        new = {"id": str(S["next_id"]), "created_time": f"{RECENT_HOUR_PREFIX}:10:00+0000",
               "field_data": json.loads(body["field_data"][0])}
        S["tests"] = [new]
        self.reply(200, {"id": new["id"]})

    def do_DELETE(self):
        lid = urlparse(self.path).path.rsplit("/", 1)[-1]
        S["writes"].append(("DELETE", lid))
        S["tests"] = [t for t in S["tests"] if t["id"] != lid]
        self.reply(200, {"success": True})


def rpc(self, fn, a):
    D = S["db"]
    D["calls"].append(fn)
    if D["down"]:
        return self.reply(503, {"error": "database unavailable"})
    if a.get("p_key") != SYNC_KEY:
        return self.reply(401, {"error": "lead capture key rejected"})
    norm = lambda e: (e or "").strip().lower() if re.fullmatch(r"[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,24}", (e or "").strip().lower()) else None
    if fn == "fn_lead_capture_upsert":
        e = norm(a["p_email"])
        if e is None: st = "no_email"
        elif e not in D["list"]: D["list"][e] = True; st = "added"
        else: st = "already_on_list" if D["list"][e] else "unsubscribed"
        D["contacts"].setdefault(a["p_lead_id"], dict(a, status=st))
        return self.reply(200, {"result": st})
    if fn == "fn_lead_capture_unsubscribe":
        e = norm(a["p_email"]); was = D["list"].get(e)
        D["list"][e] = False
        return self.reply(200, {"result": "already_unsubscribed" if was is False else "unsubscribed"})
    if fn == "fn_lead_capture_stats":
        c = D["contacts"].values()
        return self.reply(200, {"result": {"leads": len(c), "on_list": sum(D["list"].get(norm(x["p_email"])) is True for x in c),
                                "unsubscribed": sum(D["list"].get(norm(x["p_email"])) is False for x in c),
                                "no_email": sum(norm(x["p_email"]) is None for x in c), "with_account": len(D.get("accounts", {}))}})
    if fn == "fn_lead_capture_welcome_unclaim":
        lid = a.get("p_lead_id")
        D.setdefault("welcomed", set()).discard(lid)
        return self.reply(200, {"result": True})
    if fn == "fn_lead_capture_welcome_claim":
        lid = a.get("p_lead_id")
        if lid in D.get("welcomed", set()):
            return self.reply(200, {"result": "already_sent"})
        c = D["contacts"].get(lid) or {}
        e = norm(c.get("p_email"))
        if e and e in D.get("accounts", {}):
            return self.reply(200, {"result": "has_account"})
        if e and D["list"].get(e) is False:
            return self.reply(200, {"result": "suppressed"})
        D.setdefault("welcomed", set()).add(lid)
        return self.reply(200, {"result": "claimed"})
    if fn == "fn_lead_capture_bounce":
        e = norm(a.get("p_email")); was = D["list"].get(e)
        D["list"][e] = False; D.setdefault("bounced", set()).add(e)
        return self.reply(200, {"result": "already_suppressed" if was is False else "suppressed"})
    if fn == "fn_lead_capture_day_status":
        out = {}
        for lid in (a.get("p_lead_ids") or []):
            c = D["contacts"].get(lid) or {}
            e = norm(c.get("p_email"))
            acc = D.get("accounts", {}).get(e) or {}
            out[lid] = {
                "signed_up": bool(acc),
                "username": acc.get("username"),
                "is_vip": bool(acc.get("is_vip")),
                "bounced": e in D.get("bounced", set()),
                "capi_synced": lid in D["contacts"],
            }
        return self.reply(200, {"result": out})
    if fn == "fn_lead_capture_followup_due":
        return self.reply(200, {"result": list(D.get("followup_due", []))})
    if fn == "fn_lead_capture_followup_mark":
        k = (a.get("p_lead_id"), a.get("p_stage"))
        if k in D.get("followup_marked", set()):
            return self.reply(200, {"result": "already_sent"})
        D.setdefault("followup_marked", set()).add(k)
        return self.reply(200, {"result": "marked"})
    if fn == "fn_lead_capture_record_reply":
        D.setdefault("replies", []).append(norm(a.get("p_email")))
        return self.reply(200, {"result": "recorded"})
    return self.reply(400, {"error": "unknown action"})


Fake.rpc = rpc


class IMAP(socketserver.StreamRequestHandler):
    """Just enough IMAP for imaplib: LOGIN, EXAMINE, UID SEARCH, UID FETCH, LOGOUT. Records every command."""
    def handle(self):
        w = lambda s: self.wfile.write(s if isinstance(s, bytes) else (s + "\r\n").encode())
        w("* OK fake imap ready")
        while True:
            line = self.rfile.readline().decode(errors="replace").strip()
            if not line: return
            tag, _, rest = line.partition(" "); words = rest.split(" "); cmd = words[0].upper()
            S["imap_cmds"].append(cmd + (" " + words[1].upper() if cmd == "UID" else "") + (" " + rest.upper() if "FETCH" in rest.upper() else ""))
            if cmd == "CAPABILITY": w("* CAPABILITY IMAP4rev1"); w(f"{tag} OK done")
            elif cmd == "LOGIN":
                if S["imap_pw"] not in rest: w(f"{tag} NO [AUTHENTICATIONFAILED] bad password")
                else: w(f"{tag} OK logged in")
            elif cmd in ("EXAMINE", "SELECT"):
                w(f"* {len(S['inbox'])} EXISTS"); w("* OK [UIDVALIDITY 777] ok"); w(f"{tag} OK [READ-ONLY] done")
            elif cmd == "UID" and words[1].upper() == "SEARCH":
                w("* SEARCH " + " ".join(str(u) for u, _ in S["inbox"])); w(f"{tag} OK done")
            elif cmd == "UID" and words[1].upper() == "FETCH":
                uid = int(words[2]); raw = dict(S["inbox"])[uid]
                w(f"* {uid} FETCH (UID {uid} BODY[]<0> {{{len(raw)}}}".encode() + b"\r\n" + raw + b")\r\n"); w(f"{tag} OK done")
            elif cmd == "LOGOUT": w("* BYE"); w(f"{tag} OK bye"); return
            else: w(f"{tag} BAD unsupported")


def reply_mail(sender, subject, body):
    return (f"From: Someone <{sender}>\r\nTo: Support@Smarter.Poker\r\nSubject: {subject}\r\n"
            f"Content-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n").encode()


class SMTP(socketserver.StreamRequestHandler):
    def handle(self):
        w = lambda s: self.wfile.write((s + "\r\n").encode())
        w("220 fake"); rcpt = None
        while True:
            line = self.rfile.readline().decode(errors="replace")
            if not line: return
            cmd = line.strip().upper()
            if cmd.startswith(("EHLO", "HELO")): w("250 fake")
            elif cmd.startswith("MAIL"): w("250 ok")
            elif cmd.startswith("RCPT"): rcpt = line.strip()[8:].strip("<>"); w("250 ok")
            elif cmd == "DATA":
                w("354 go"); data = b""
                while not data.endswith(b"\r\n.\r\n"): data += self.rfile.readline()
                S["mail"].append((rcpt, data.decode(errors="replace"))); w("250 queued")
            elif cmd == "QUIT": w("221 bye"); return
            else: w("250 ok")


class TS(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True; daemon_threads = True


srv = HTTPServer(("127.0.0.1", 0), Fake); threading.Thread(target=srv.serve_forever, daemon=True).start()
mail = TS(("127.0.0.1", 0), SMTP); threading.Thread(target=mail.serve_forever, daemon=True).start()
imap = TS(("127.0.0.1", 0), IMAP); threading.Thread(target=imap.serve_forever, daemon=True).start()
SYNC_KEY = "k" * 64
BASE = dict(os.environ, META_TOKEN=TOKEN, CHANNELS="stdout", SECOND_CHECK_AFTER="0", DAILY_REPORT_HOUR="24",
            SELFTEST_WAIT="1", GRAPH_BASE=f"http://127.0.0.1:{srv.server_port}/v25.0",
            DOH_BASE=f"http://127.0.0.1:{srv.server_port}/doh")
MAILENV = dict(WELCOME_EMAIL="on", SMTP_HOST="127.0.0.1", SMTP_PORT=str(mail.server_address[1]),
               SMTP_PASSWORD="pw", SMTP_INSECURE_TEST="yes", POSTAL_ADDRESS="PO Box 1, Testville, IL 60000")
home = None
passed = []


def fresh():
    global home
    home = tempfile.mkdtemp()
    shutil.copy(HERE / "logo.png", Path(home, "logo.png"))
    S.update(mode="ok", forms={}, badforms=[], leads=[], tests=[], gets=0, writes=[], mail=[], perms=list(PERMS), dns=dict(DNS_OK),
             db={"list": {}, "contacts": {}, "calls": [], "down": False, "welcomed": set(), "bounced": set(), "accounts": {}, "followup_due": [], "followup_marked": set(), "replies": []},
             inbox=[], imap_cmds=[], imap_pw="pw", insights={}, prefill_calls=0)


def run(cmd="once", **extra):
    r = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), cmd],
                       env=dict(BASE, LEAD_WATCHER_HOME=home, **extra), capture_output=True, text=True)
    assert not r.stderr, r.stderr
    return r.stdout


def log(): return Path(home, "checks.log").read_text()
def alerts(): return Path(home, "alerts.log").read_text() if Path(home, "alerts.log").exists() else ""
def ok(name): passed.append(name); print("PASS  " + name)
NEW = "NEW SMARTER POKER LEAD"

# 1 alert once, never twice
fresh(); S["leads"] = [lead(101, "Real Player One")]
assert run().count(NEW) == 1 and NEW not in run() and NEW not in run()
ok("a new lead alerts once and stays silent on later checks")

# 1b every form on the Page is watched, including one created later (the Dec 18, 2026 miss)
S["forms"] = {"222": [lead(150, "From New Form", ad="Trailer v6")]}
out = run(); assert out.count(NEW) == 1 and "From New Form" in out and NEW not in run()
assert "now also watching lead form: Form 222" in log() and "ok | forms 2 |" in log() and "FORM PROBLEM" not in log()
S["badforms"] = ["222"]; S["leads"].append(lead(151, "Old Form Still Works"))
out = run(); assert out.count(NEW) == 1 and "Old Form Still Works" in out and "FORM PROBLEM" in log()
run(); assert "A LEAD FORM CANNOT BE READ" in run() and "A LEAD FORM CANNOT BE READ" not in run()
S["badforms"] = ["list"]; S["forms"]["222"].append(lead(152, "List Refused"))
out = run(); assert out.count(NEW) == 1 and "List Refused" in out, "remembered forms must still be read"
S["badforms"] = []; assert NEW not in run()
ok("every form on the Page alerts, a new form needs no setting, and one broken form never hides the others")

# 2 blind once per day, recovery, leads during outage not lost
S["mode"] = "expired"; a, b = run(), run(); assert "BLIND" in a and "BLIND" not in b
S["mode"] = "ok"; S["leads"] += [lead(102, "Second"), lead(103, "Organic", ad=None)]
out = run(); assert "CAN SEE AGAIN" in out and out.count(NEW) == 2 and "not provided by Meta" in out
ok("access loss alerts once, recovery is announced, leads that arrived meanwhile still alert")

# 3 a broken channel: retried, not dropped, not doubled
S["leads"].append(lead(104, "Flaky"))
assert run(CHANNELS="stdout,nosuchchannel").count(NEW) == 1 and NEW not in run()
assert all(alerts().count(f"[lead {i}]") == 1 for i in (101, 102, 103, 104))
ok("a failed delivery channel is retried without dropping or doubling the lead")

# 4 overlapping runs
ps = [subprocess.Popen([sys.executable, "-I", str(HERE / "lead_watcher.py"), "check"],
                       env=dict(BASE, LEAD_WATCHER_HOME=home, SECOND_CHECK_AFTER="2"), stdout=subprocess.PIPE, text=True)
      for _ in range(2)]
assert sum(p.communicate()[0].count(NEW) for p in ps) == 0 and "previous check is still running" in log()
ok("two checks started together: one runs, the other steps aside")

# 5 the real failure from install day: token pasted five times, and a garbage token
assert NEW not in run(META_TOKEN=TOKEN * 5) and log().splitlines()[-1].count("| ok |") == 1
before = S["gets"]; run(META_TOKEN="not-a-token-at-all")
assert S["gets"] == before and "does not look like a Meta token" in log().splitlines()[-1]
out = run("doctor", META_TOKEN="garbage"); assert out.startswith("FIX") and "pasted wrong" in out
assert "OK    Meta accepts the token" in run("doctor", META_TOKEN=TOKEN * 5 + "\n")
ok("a token pasted several times is repaired; a wrong token is named plainly without calling Meta; doctor reports both")

# 6 test leads are labelled, never emailed; welcome email goes once to real leads only
fresh(); S["leads"] = [lead(201, "Anna Real", "anna@gmail.com"), lead(202, "Bad Email", "not-an-email"),
                       lead(203, "<test lead: dummy data for full_name>", "test@fb.com")]
S["tests"] = [lead(204, "Tool Tester", "tool@example.com", ad=None)]
out = run(**MAILENV)
assert out.count(NEW) == 2 and out.count("TEST LEAD, NOT A REAL PLAYER") == 2
run(**MAILENV); run(**MAILENV)
assert [m[0] for m in S["mail"]] == ["anna@gmail.com"], S["mail"]
m, plain, html, imgs = parts(S["mail"][0][1])
assert "Support@Smarter.Poker" in m["From"] and m["Subject"] == "Welcome To Smarter.Poker: Your First Month Of VIP Is $1"
for piece in ("Welcome To Smarter.Poker, Anna", "$1 First Month VIP", "25 Chips", "500 Diamonds", "1 Month VIP",
              "Then $20 A Month. Cancel Anytime After The First 10 Days Of Activation.", "Reply STOP", "https://smarter.poker"):
    assert piece in plain, piece
    assert piece in html or piece == "25 Chips" or piece == "500 Diamonds" or piece == "1 Month VIP", piece
assert "Text Our Customer Service Number At 708-886-3172 Or Just Reply To This Email." in plain
assert "708-886-3172" in html and "PO Box 1" in plain and "PO Box 1" in html
cards = re.findall(r'height:44px[^>]*>([^<]+)</td></tr><tr><td[^>]*height:34px[^>]*>\s*([^<]+)</td>', html)
assert cards == [("25", "Chips"), ("500", "Diamonds"), ("1", "Month VIP")], cards      # identical fixed-size cards
assert html.count("white-space:nowrap") >= 7
for piece in ("Sign Up And Start Playing Today", "https://smarter.poker/i/ZG9YGMZ", "Only At Smarter.Poker"):
    assert piece in plain and piece in html, piece
assert html.count('href="https://smarter.poker/i/ZG9YGMZ"') == 3
assert m["Date"] and m["Message-ID"].endswith("@smarter.poker>") and m["List-Unsubscribe"] == "<mailto:Support@Smarter.Poker?subject=STOP>"
assert "cid:smarterpokerlogo" in html and len(imgs) == 1 and imgs[0]["Content-ID"] == "<smarterpokerlogo>"
assert imgs[0].get_content() == (HERE / "logo.png").read_bytes()
visible = re.sub(r"<[^>]+>", " ", html).replace("&nbsp;", " ")
assert all_title_case(plain) == [] and all_title_case(visible) == [], (all_title_case(plain), all_title_case(visible))
ok("welcome email: exactly one, to the real lead only, from Support@Smarter.Poker, logo embedded, offer and renewal price stated, every word capitalised")

# 7 welcome email stays off by default, and needs password + logo
fresh(); S["leads"] = [lead(301, "Carl Real", "carl@gmail.com")]
os.rename(Path(home, "logo.png"), Path(home, "logo.off"))
run(); run(**MAILENV); os.rename(Path(home, "logo.off"), Path(home, "logo.png")); run(**dict(MAILENV, SMTP_PASSWORD=""))
assert S["mail"] == []
run(**dict(MAILENV, SMTP_PORT="1"))            # mail server down: known failure, retried later
assert "welcome email failed" in log() and S["mail"] == []
run(**MAILENV); run(**MAILENV); assert [m[0] for m in S["mail"]] == ["carl@gmail.com"]
ok("welcome email is off unless switched on with a password and a logo; a failed send is retried once the server is back, never doubled")

# 8 self-test end to end, cleans up, and the write guard
fresh(); S["leads"] = [lead(401, "Existing Real")]; S["tests"] = [lead(402, "Old Test", "old@example.com")]
run()
out = run("selftest")
res = Path(home, "selftest_result.txt").read_text(); print("      " + res.strip().replace("\n", "\n      "))
assert "SELF-TEST PASSED" in res and "did NOT alert a second time" in res and "removed the fake test lead" in res
assert S["tests"] == [] and S["leads"][0]["id"] == "401"
assert all(m == "DELETE" or p.endswith("/test_leads") for m, p in S["writes"])
assert out.count("TEST LEAD, NOT A REAL PLAYER") == 1 and "self-test PASSED" in out.replace("Lead watcher ", "") + log()
spec = importlib.util.spec_from_file_location("lw", HERE / "lead_watcher.py"); lw = importlib.util.module_from_spec(spec)
os.environ["LEAD_WATCHER_HOME"] = home; spec.loader.exec_module(lw)
cfg = dict(lw.DEFAULTS, GRAPH_BASE=BASE["GRAPH_BASE"], META_TOKEN=TOKEN); n = len(S["writes"])
for bad in (dict(method="DELETE", lead_id="401"), dict(method="DELETE", lead_id="../act_1/campaigns"),
            dict(method="POST", lead_id="401"), dict(method="PUT")):
    try: lw.graph_test_lead_write(bad.pop("method"), cfg, "PAGE", **bad); raise SystemExit("guard failed")
    except RuntimeError: pass
assert len(S["writes"]) == n
ok("self-test: fake lead alerts once, no repeat, cleaned up; the code refuses to write to anything but a test lead")

# 9 self-test fails loudly when Meta hides leads
fresh(); real_get = Fake.do_GET
def hiding(self):
    if urlparse(self.path).path.endswith("/test_leads"): S["gets"] += 1; return self.reply(200, {"data": []})
    return real_get(self)
Fake.do_GET = hiding; run("selftest"); Fake.do_GET = real_get
assert "SELF-TEST FAILED" in Path(home, "selftest_result.txt").read_text() and "never saw the test lead" in alerts()
ok("self-test fails loudly, with the reason, when Meta hides leads from the token")

# 10 scheduled entry: trigger file runs the self-test once; two checks per launch
fresh(); S["leads"] = [lead(501, "Sched Real")]; Path(home).mkdir(exist_ok=True); Path(home, "run_selftest").write_text("")
run("check", SECOND_CHECK_AFTER="1")
assert not Path(home, "run_selftest").exists() and "self-test PASSED" in log()
assert sum("| ok |" in l for l in log().splitlines()) >= 4
n = log().count("self-test"); run("check"); assert log().count("self-test") == n
ok("scheduled run: does a second check after the pause, and runs a requested self-test exactly once")

# 11 daily report once per day, and purge of old alert text
ap = Path(home, "alerts.log"); old = (datetime.now(timezone.utc) - timedelta(days=45)).isoformat()
ap.write_text(f"[lead 1] logged {old}\nOLD PRIVATE TEXT\n\n[lead 2]\nUNDATED TEXT\n\n" + ap.read_text())
o1 = run("check", DAILY_REPORT_HOUR="0"); o2 = run("check", DAILY_REPORT_HOUR="0")
assert o1.count("Lead watcher daily report") == 1 and "daily report" not in o2.lower()
assert "Leads in the last 24 hours: 1 (Lightning Ad 1: 1)" in o1 and "Deleted 1 alert records" in o1
t = ap.read_text(); assert "OLD PRIVATE TEXT" not in t and "UNDATED TEXT" in t and "[lead 2] logged " in t and "[lead 501]" in t
assert oct(ap.stat().st_mode & 0o777) == "0o600"
ok("daily report goes out once a day with per-ad counts; alert text older than 30 days is deleted")

# 12 the version-1 seen list already on the Mac upgrades in place
fresh(); Path(home).mkdir(exist_ok=True); d = sqlite3.connect(Path(home, "seen.db"))
d.execute("CREATE TABLE seen(lead_id TEXT PRIMARY KEY, submitted_at TEXT, first_seen_at TEXT, status TEXT, "
          "delivered TEXT DEFAULT '[]', attempts INTEGER DEFAULT 0, alerted_at TEXT)")
d.execute("CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT)")
d.execute(f"INSERT INTO seen VALUES('601','{RECENT_HOUR_PREFIX}:01:05+0000','x','alerted','[\"file\",\"stdout\"]',1,'x')"); d.commit(); d.close()
S["leads"] = [lead(601, "Already Alerted"), lead(602, "Fresh One")]
out = run(); assert out.count(NEW) == 1 and "Fresh One" in out and "Already Alerted" not in out
ok("the version-1 seen list upgrades in place: old leads stay silent, new ones alert")

# 13 privacy and read-only
for h in [home]:
    raw = Path(h, "seen.db").read_bytes() + (Path(h, "seen.db-wal").read_bytes() if Path(h, "seen.db-wal").exists() else b"")
    assert b"gmail.com" not in raw and b"Fresh One" not in raw and b"5555550100" not in raw
assert TOKEN not in log() and TOKEN not in alerts()
ok("seen list holds no names, emails or phones; the token never appears in any log")

# 14 on-Mac watchdog and gap detection
fresh(); S["leads"] = []; run()
assert run("watchdog") == ""                                   # healthy: silent
lp = Path(home, "checks.log"); stale = (datetime.now(lw.CHICAGO) - timedelta(minutes=40)).strftime("%Y-%m-%d %H:%M:%S CST")
lp.write_text(stale + " | ok | leads found 0 | new 0 | alerted 0\n")
a, b = run("watchdog"), run("watchdog")
assert "LEAD WATCHER HAS STOPPED" in a and "install.sh" in a and b == ""
run(); c, d2 = run("watchdog"), run("watchdog"); assert "running again" in c and d2 == ""
Path(home, "errors.log").write_text("Traceback (most recent call last): boom\n")
assert "program errors" in run("watchdog") and run("watchdog") == ""
d = sqlite3.connect(Path(home, "seen.db")); d.execute("INSERT OR REPLACE INTO state VALUES('last_run_at',?)",
    ((datetime.now(timezone.utc) - timedelta(hours=3)).isoformat(),)); d.commit(); d.close()
o = run("check"); assert "WAS OFF FOR A WHILE" in o and "WAS OFF" not in run("check")
ok("on-Mac watchdog texts once when checks stop or crash and again when they resume; a sleep gap is reported on wake")

# 15 test email on request
fresh(); S["leads"] = []; Path(home, "send_test_email").write_text("daniel@bekavactrading.com\n")
a, b = run("check"), run("check")
assert "Test welcome email is waiting" in a and "waiting" not in b and Path(home, "send_test_email").exists() and S["mail"] == []
c = run("check", SMTP_HOST=MAILENV["SMTP_HOST"], SMTP_PORT=MAILENV["SMTP_PORT"], SMTP_PASSWORD="pw", SMTP_INSECURE_TEST="yes")
assert "Test welcome email sent" in c and [x[0] for x in S["mail"]] == ["daniel@bekavactrading.com"]
assert not Path(home, "send_test_email").exists() and "Welcome To Smarter.Poker, Daniel" in parts(S["mail"][0][1])[1]
run("check", **MAILENV); assert len(S["mail"]) == 1
Path(home, "send_test_email").write_text("not an address"); run("check", **MAILENV)
assert len(S["mail"]) == 1 and "not a valid email" in log()
Path(home, "send_test_email").write_text("x@y.com"); o = run("check", **dict(MAILENV, SMTP_PORT="1"))
assert "Test welcome email FAILED" in o and not Path(home, "send_test_email").exists()
ok("a test email is sent once on request, waits (and says so once) while no password is saved, and reports a failure by text")

# 16 backup alert channel by email
fresh(); S["leads"] = [lead(701, "Email Channel", "ec@gmail.com")]
env = dict(MAILENV, WELCOME_EMAIL="off", CHANNELS="stdout,email", ALERT_EMAIL_TO="owner@smarter.poker")
run(**env); run(**env)
assert [x[0] for x in S["mail"]] == ["owner@smarter.poker"] and "ec@gmail.com" in parts(S["mail"][0][1])[1]
ok("backup alert by email: one email per lead to the owner address")

# 17 repeat person and suspicious details are flagged, never dropped
fresh(); S["leads"] = [lead(801, "Rita Real", "rita@gmail.com")]; run(**MAILENV)
S["leads"].append(lead(802, "Rita Real", "RITA@gmail.com ", ad="Bankroll Ad 3"))
bad = lead(803, "x9", "who@mailinator.com"); bad["field_data"][2]["values"] = ["12345"]; S["leads"].append(bad)
out = run(**MAILENV); run(**MAILENV)
assert "same email as an earlier lead" in out and out.count(NEW) == 2
assert "Check: phone number looks wrong; throwaway email address; name looks made up" in out
assert sorted(x[0] for x in S["mail"]) == ["rita@gmail.com", "who@mailinator.com"]
ok("a repeat person is flagged and gets no second welcome email; suspicious details are flagged but still alerted")

# 18 lost permission is reported; seen list is backed up daily
fresh(); S["leads"] = [lead(901, "Perm Real")]; S["perms"] = [p for p in PERMS if p != "leads_retrieval"]
o = run("check", DAILY_REPORT_HOUR="0")
assert "WARNING: the Meta token has lost: leads_retrieval" in o
bk = list(Path(home, "backups").glob("seen-*.db")); assert len(bk) == 1 and oct(bk[0].stat().st_mode & 0o777) == "0o600"
d = sqlite3.connect(bk[0]); assert d.execute("select count(*) from seen").fetchone()[0] == 1; d.close()
ok("a lost Meta permission is called out in the daily report; the seen list is backed up every day")

# 19 the welcome email polices itself before every send
fresh(); lw.HOME = Path(home)
cfgv = dict(lw.DEFAULTS, POSTAL_ADDRESS="PO Box 1, Testville, IL 60000")
sample = lead(1, "anna real", "anna@gmail.com")
good = lw.build_welcome(cfgv, sample); assert lw.validate_welcome(cfgv, good) == [], lw.validate_welcome(cfgv, good)
broken = lw.build_welcome(cfgv, sample); broken.replace_header("Subject", "welcome to smarter.poker")
assert "capital" in " ".join(lw.validate_welcome(cfgv, broken))
assert "signup link" in " ".join(lw.validate_welcome(dict(cfgv, SIGNUP_URL="https://evil.example/x"), lw.build_welcome(dict(cfgv, SIGNUP_URL="https://evil.example/x"), sample)))
os.rename(Path(home, "logo.png"), Path(home, "logo.off"))
assert "logo" in " ".join(lw.validate_welcome(cfgv, lw.build_welcome(cfgv, sample))); os.rename(Path(home, "logo.off"), Path(home, "logo.png"))
S["leads"] = [lead(1001, "Gate Real", "gate@gmail.com")]
o1 = run(**dict(MAILENV, SIGNUP_URL="http://smarter.poker/x")); o2 = run(**dict(MAILENV, SIGNUP_URL="http://smarter.poker/x"))
assert "WELCOME EMAIL BLOCKED" in o1 and "BLOCKED" not in o2 and S["mail"] == [] and o1.count(NEW) == 1
run(**MAILENV); assert [x[0] for x in S["mail"]] == ["gate@gmail.com"]
ok("the welcome email checks itself before every send; a broken one goes to nobody, the owner is told once, and it sends after the fix")

# 20 a dead mailbox never burns a lead's welcome email
fresh(); S["leads"] = [lead(1101, "Mail Down", "md@gmail.com")]
outs = [run(**dict(MAILENV, SMTP_PORT="1")) for _ in range(6)]
assert sum("WELCOME EMAILS ARE FAILING" in o for o in outs) == 1 and S["mail"] == []
run(**MAILENV); run(**MAILENV); assert [x[0] for x in S["mail"]] == ["md@gmail.com"]
d = sqlite3.connect(Path(home, "seen.db")); d.execute("UPDATE seen SET welcome_status=NULL, welcome_attempts=0, submitted_at='2026-12-01T00:00:00+0000'"); d.commit(); d.close()
run(**MAILENV); assert len(S["mail"]) == 1 and "3 days late" in run("show")
ok("a mailbox outage keeps leads queued (owner told once a day) and sends when it returns; nobody is emailed days late")

# 21 a damaged or lost seen list repairs itself without re-emailing anyone
fresh(); S["leads"] = [lead(1201, "Before Backup", "bb@gmail.com")]
run("check", **dict(MAILENV, DAILY_REPORT_HOUR="0")); assert len(S["mail"]) == 1 and list(Path(home, "backups").glob("seen-*.db"))
S["leads"].append(lead(1202, "After Backup", "ab@gmail.com")); run(**MAILENV); assert len(S["mail"]) == 2
for f in Path(home).glob("seen.db*"): f.write_bytes(b"this is not a database at all" * 50)
o = run(**MAILENV)
assert "REPAIRED ITS SEEN LIST" in o and "restored from the last daily backup" in o
assert o.count(NEW) == 1 and "After Backup" in o and "may be a repeat alert" in o and "Before Backup" not in o
run(**MAILENV); assert len(S["mail"]) == 2, "someone got a second welcome email after recovery"
for f in list(Path(home).glob("seen.db*")) + list(Path(home, "backups").glob("seen-*.db")): f.unlink()
o = run(**MAILENV); o2 = run(**MAILENV)
assert "was lost and there was no backup" in o and NEW not in o and NEW not in o2 and len(S["mail"]) == 2
S["leads"].append(lead(1203, "Brand New", "bn@gmail.com")); o = run(**MAILENV)
assert o.count(NEW) == 1 and len(S["mail"]) == 3
ok("a damaged seen list is restored from backup (repeats labelled, no second welcome email); with no backup it starts clean without alerting or emailing anyone again")

# 22 settings file heals itself
fresh(); S["leads"] = []; envf = Path(home, ".env"); envf.write_text(f"META_TOKEN={TOKEN}\nCHANNELS=stdout\n"); os.chmod(envf, 0o644)
bare = {k: v for k, v in BASE.items() if k not in ("META_TOKEN", "CHANNELS")}
def run_bare(cmd="once", **extra):
    r = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), cmd], env=dict(bare, LEAD_WATCHER_HOME=home, **extra), capture_output=True, text=True)
    assert not r.stderr, r.stderr; return r.stdout
run_bare("check", DAILY_REPORT_HOUR="0"); assert oct(envf.stat().st_mode & 0o777) == "0o600"
assert oct(Path(home, "backups", "env.backup").stat().st_mode & 0o777) == "0o600"
envf.unlink(); run_bare(); assert envf.exists() and "restored from the daily backup" in log() and log().splitlines()[-1].count("| ok |")
ok("the settings file is kept private automatically and is restored from backup if it disappears")

# 23 a dead alert route is announced, by a second route
fresh(); S["leads"] = [lead(1301, "Route Down")]
env = dict(CHANNELS="stdout,nosuchchannel", NOTICE_EMAIL_TO="owner@smarter.poker", SMTP_HOST="127.0.0.1",
           SMTP_PORT=MAILENV["SMTP_PORT"], SMTP_PASSWORD="pw", SMTP_INSECURE_TEST="yes")
outs = [run(**env) for _ in range(5)]
assert sum("LEAD ALERTS ARE NOT GETTING THROUGH" in o for o in outs) == 1 and sum(o.count(NEW) for o in outs) == 1
subjects = [parts(x[1])[0]["Subject"] for x in S["mail"]]
assert subjects == ["LEAD ALERTS ARE NOT GETTING THROUGH"] and "Route Down" not in S["mail"][0][1]
ok("when an alert route keeps failing the owner is told once a day, also by email, with no lead details in that email")

# 24 independent watchdog: a damaged or crashing program is rolled back to the last good one
app = tempfile.mkdtemp()
for f in ("lead_watcher.py", "watchdog.py", "logo.png"): shutil.copy(HERE / f, Path(app, f))
def app_run(prog, cmd, **extra):
    r = subprocess.run([sys.executable, "-I", str(Path(app, prog)), cmd], env=dict(BASE, LEAD_WATCHER_HOME=app, **extra), capture_output=True, text=True)
    return r.stdout + r.stderr
S.update(leads=[lead(1401, "Roll Real")], tests=[], mail=[])
assert NEW in app_run("lead_watcher.py", "check") and Path(app, "lead_watcher.good.py").read_bytes() == (HERE / "lead_watcher.py").read_bytes()
assert app_run("watchdog.py", "run") == ""                                  # healthy: silent
Path(app, "lead_watcher.py").write_text("def broken(:\n")                    # a bad file lands
o = app_run("watchdog.py", "run")
assert "REPAIRED ITSELF" in o and Path(app, "lead_watcher.py").read_bytes() == (HERE / "lead_watcher.py").read_bytes()
assert len(list(Path(app).glob("lead_watcher.broken-*.py"))) == 1 and app_run("watchdog.py", "run") == ""
Path(app, "lead_watcher.py").write_text("import sys\nraise RuntimeError('new version crashes')\n")   # loads, then crashes
Path(app, "errors.log").write_text("Traceback: new version crashes\n")
o = app_run("watchdog.py", "run"); assert "REPAIRED ITSELF" in o and "crashing" in o
S["leads"].append(lead(1402, "After Rollback")); o = app_run("lead_watcher.py", "once"); assert o.count(NEW) == 1 and "After Rollback" in o
Path(app, "lead_watcher.py").write_text("def broken(:\n"); Path(app, "lead_watcher.good.py").unlink()
a, b = app_run("watchdog.py", "run"), app_run("watchdog.py", "run"); assert "PROGRAM IS DAMAGED" in a and b == ""
ok("the separate watchdog puts the last good program back when the file is damaged or a new version crashes, and says so")

# 25 the domain's anti-spam records are watched every day
fresh(); S["leads"] = []
o = run("check", **dict(MAILENV, DAILY_REPORT_HOUR="0")); assert "SPAM" not in o
assert "OK    the domain's anti-spam records (SPF, DKIM, DMARC) are in place" in run("doctor", **MAILENV)
for name, bad, word in (("smarter.poker", ['"v=spf1 include:_spf.google.com ~all"'], "no longer lists privateemail"),
                        ("smarter.poker", ['"v=spf1 include:spf.privateemail.com ~all"', '"v=spf1 -all"'], "duplicated"),
                        ("_dmarc.smarter.poker", [], "DMARC"), ("default._domainkey.smarter.poker", [], "DKIM")):
    fresh(); S["dns"][name] = bad
    o = run("check", **dict(MAILENV, DAILY_REPORT_HOUR="0")); assert "EMAIL MAY GO TO SPAM" in o and word in o, (word, o)
    assert "FIX   email may go to spam" in run("doctor", **MAILENV)
fresh(); o = run("check", **dict(MAILENV, DAILY_REPORT_HOUR="0", DOH_BASE="http://127.0.0.1:1/x")); assert "SPAM" not in o and "daily report" in o.lower()
S["leads"] = [lead(1501, "Header Real", "hr@gmail.com")]; S["mail"] = []
run(**dict(MAILENV, CHANNELS="stdout,email", ALERT_EMAIL_TO="o@smarter.poker", NOTICE_EMAIL_TO="o@smarter.poker"))
assert len(S["mail"]) == 2 and all(parts(x[1])[0]["Date"] for x in S["mail"])
ok("the domain's anti-spam records are checked daily and at install; any change is called out; every email carries a date and a real opt-out header")

# 26 every real lead lands on the marketing list once; test leads never do; unsubscribed people are never re-added
LIST = dict(SUPABASE_URL=f"http://127.0.0.1:{srv.server_port}", SUPABASE_PUBLISHABLE_KEY="sb_publishable_test",
            LEAD_SYNC_KEY=SYNC_KEY, IMAP_HOST="127.0.0.1", IMAP_PORT=str(imap.server_address[1]),
            SMTP_PASSWORD="pw", SMTP_INSECURE_TEST="yes", STOP_CHECK_MINUTES="0")
fresh(); D = S["db"]; D["list"]["gone@gmail.com"] = False; D["list"]["owner@gmail.com"] = True
S["leads"] = [lead(1601, "Ann New", "ann@gmail.com"), lead(1602, "Owner Again", "OWNER@gmail.com"),
              lead(1603, "Gone Person", "gone@gmail.com"), lead(1604, "No Mail", "nope")]
S["tests"] = [lead(1605, "Tool Tester", "tool@example.com", ad=None)]
o = run(**LIST)
assert "added to marketing list 1" in log() and set(D["contacts"]) == {"1601", "1602", "1603", "1604"}, D["contacts"]
assert D["list"] == {"gone@gmail.com": False, "owner@gmail.com": True, "ann@gmail.com": True}
assert D["contacts"]["1601"]["p_full_name"] == "Ann New" and D["contacts"]["1601"]["p_phone"] == "+15555550100" \
    and D["contacts"]["1601"]["p_ad_name"] == "Lightning Ad 1"
n = D["calls"].count("fn_lead_capture_upsert"); run(**LIST); run(**LIST); assert D["calls"].count("fn_lead_capture_upsert") == n
sh = run("show", **LIST)
assert "marketing list: added" in sh and "marketing list: unsubscribed" in sh and "marketing list: no_email" in sh
assert sh.count("marketing list:") == 4                                    # the test lead gets no list line at all
ok("every real lead is saved to the marketing list exactly once with name, phone and ad; test leads never; opt-outs stay out")

# 27 database down or key wrong: leads wait on the Mac, owner told once a day, nothing lost, then it catches up
fresh(); D = S["db"]; D["down"] = True; S["leads"] = [lead(1701, "Wait Real", "wait@gmail.com")]
outs = [run(**LIST) for _ in range(4)]
assert sum("NOT REACHING THE MARKETING LIST" in o for o in outs) == 1 and sum(o.count(NEW) for o in outs) == 1
assert D["list"] == {} and "marketing list sync failed" in log()
D["down"] = False; run(**LIST); assert D["list"] == {"wait@gmail.com": True}
S["leads"].append(lead(1702, "Key Real", "key@gmail.com"))
run(**dict(LIST, LEAD_SYNC_KEY="wrong" * 10)); assert "key rejected" in log() and "key@gmail.com" not in D["list"]
assert "FIX   the marketing list refused this watcher" in run("doctor", **dict(LIST, LEAD_SYNC_KEY="wrong" * 10))
run(**LIST); assert D["list"].get("key@gmail.com") is True
assert "OK    the marketing list accepts this watcher" in run("doctor", **LIST)
ok("if the database is down or the key is wrong, leads wait safely, the owner is told once a day, and they catch up after")

# 28 a lead from before this feature is backfilled by re-reading it from Meta
fresh(); D = S["db"]; S["leads"] = [lead(1801, "Old Real", "old@gmail.com")]
run(); assert D["list"] == {}                                               # list sync not set up yet
keep = S["leads"]; S["leads"] = []
real_get = Fake.do_GET
def by_id_only(self):                                                       # Meta no longer lists it, but answers by ID
    if urlparse(self.path).path.endswith("/1801"): return self.reply(200, keep[0])
    return real_get(self)
Fake.do_GET = by_id_only; run(**LIST); Fake.do_GET = real_get
assert D["list"] == {"old@gmail.com": True}
ok("leads alerted before the list existed are added afterwards (re-read from Meta by ID)")

# 29 STOP replies unsubscribe, the mailbox is never changed, ordinary mail is ignored
fresh(); D = S["db"]; D["list"].update({k + "@gmail.com": True for k in "abcdefg"})
S["inbox"] = [(1, reply_mail("a@gmail.com", "Re: Welcome To Smarter.Poker", "STOP\n\n> Welcome To Smarter.Poker")),
              (2, reply_mail("b@gmail.com", "STOP", "")),
              (3, reply_mail("c@gmail.com", "Re: Welcome", "Hi, how do I stop the timer at my table?\n> Reply STOP")),
              (4, reply_mail("d@gmail.com", "Re: Welcome", "Please send me the schedule")),
              (8, reply_mail("e@gmail.com", "Re: Welcome", "Please unsubscribe me, thanks")),
              (9, reply_mail("f@gmail.com", "RE: Re: Welcome", "Can you stop emailing me")),
              (10, reply_mail("g@gmail.com", "Re: Welcome", "Who do I talk to about stopping a tournament?")),
              (5, reply_mail("support@smarter.poker", "STOP", "STOP")),
              (6, reply_mail("x@gmail.com", "question", "> STOP\nwhen does the nightly start?"))]
run(**LIST)
assert {k: v for k, v in D["list"].items()} == {"a@gmail.com": False, "b@gmail.com": False, "c@gmail.com": True,
    "d@gmail.com": True, "e@gmail.com": False, "f@gmail.com": False, "g@gmail.com": True}, D["list"]
assert log().count("(replied STOP)") == 4
writes = [c for c in S["imap_cmds"] if c.split(" ")[0] in ("SELECT", "STORE", "EXPUNGE", "COPY", "APPEND", "DELETE", "MOVE")
          or c.startswith(("UID STORE", "UID COPY", "UID MOVE", "UID EXPUNGE"))]
assert writes == [] and "EXAMINE" in S["imap_cmds"], S["imap_cmds"]
assert all("PEEK" in c for c in S["imap_cmds"] if "FETCH" in c)             # reading never marks a message as read
run(**LIST); assert log().count("(replied STOP)") == 4                       # already-read messages are not redone
S["inbox"].append((11, reply_mail("c@gmail.com", "Re: Welcome", "unsubscribe"))); run(**LIST)
assert D["list"]["c@gmail.com"] is False and log().count("(replied STOP)") == 5
ok("a STOP or unsubscribe reply removes that person; ordinary questions and quoted text are ignored; the inbox is only read, never changed")

# 30 mailbox password wrong: owner told once a day, alerts and list sync unaffected
fresh(); S["imap_pw"] = "something-else"; S["leads"] = [lead(1901, "Imap Real", "imap@gmail.com")]
outs = [run(**LIST) for _ in range(3)]
assert sum("STOP REPLIES ARE NOT BEING PROCESSED" in o for o in outs) == 1 and sum(o.count(NEW) for o in outs) == 1
assert S["db"]["list"] == {"imap@gmail.com": True}
ok("if the inbox cannot be read, the owner is told once a day and everything else keeps working")

# 31 daily report shows the list totals; footer no longer promises a single email
fresh(); D = S["db"]; S["leads"] = [lead(2001, "Rep One", "r1@gmail.com"), lead(2002, "Rep Two", "r2@gmail.com")]
o = run("check", **dict(LIST, DAILY_REPORT_HOUR="0"))
assert "Marketing list: 2 Facebook leads saved, 2 on the email list, 0 unsubscribed" in o, o
lw.HOME = Path(home); wm = lw.build_welcome(dict(lw.DEFAULTS), lead(1, "x y", "x@gmail.com")).get_body(("plain",)).get_content()
assert "One Message" not in wm and "To Stop Receiving Our Emails, Reply STOP." in wm
ok("the morning report shows marketing-list totals; the welcome email no longer says it is the only email")

# 32 LIST_SYNC=auto: silent while the marketing list is not online yet, checks only every 15 minutes,
#    then starts by itself, catches up every waiting lead, and from then on behaves exactly like on
fresh(); D = S["db"]; D["down"] = True; AUTO = dict(LIST, LIST_SYNC="auto")
S["leads"] = [lead(2101, "Auto One", "auto1@gmail.com")]
outs = [run(**AUTO) for _ in range(3)]
assert sum(o.count(NEW) for o in outs) == 1 and not any("MARKETING LIST" in o for o in outs), outs
assert D["calls"] == ["fn_lead_capture_stats"], D["calls"]                 # one probe, then quiet for 15 minutes
assert "INFO  marketing list not online yet" in run("doctor", **AUTO)
assert "waiting for the marketing list to come online" in run("check", **dict(AUTO, DAILY_REPORT_HOUR="0"))
import sqlite3 as _sq
c = _sq.connect(Path(home, "seen.db")); c.execute("UPDATE state SET value='2000-01-01T00:00:00+00:00' WHERE key='list_live_last_try'"); c.commit(); c.close()
D["down"] = False; run(**AUTO)
assert D["list"] == {"auto1@gmail.com": True} and "marketing list is online" in log()
S["leads"].append(lead(2102, "Auto Two", "auto2@gmail.com")); run(**AUTO)
assert D["list"].get("auto2@gmail.com") is True, D["list"]
assert D["calls"].count("fn_lead_capture_stats") == 3, D["calls"]          # first probe, doctor, the probe that found it online; none after
D["down"] = True; S["leads"].append(lead(2103, "Auto Three", "auto3@gmail.com"))
assert "NOT REACHING THE MARKETING LIST" in run(**AUTO)                    # once online, a failure is reported like on
ok("auto list sync waits silently for the marketing list, starts by itself, catches up, then reports failures like on")

# app blocked by Meta: says so plainly, still honours STOP replies, and loses no lead
fresh(); D = S["db"]; S["leads"] = [lead(2201, "Before Block", "before@gmail.com")]; run(**LIST)
assert D["list"]["before@gmail.com"] is True
S["mode"] = "appblocked"; S["inbox"] = [(1, reply_mail("before@gmail.com", "Re: Welcome", "STOP"))]
a, b = run(**LIST), run(**LIST)
assert "new token will NOT fix it" in a and "BLIND" not in b
assert D["list"]["before@gmail.com"] is False and log().count("(replied STOP)") == 1
S["mode"] = "ok"; S["leads"].append(lead(2202, "During Block", "during@gmail.com"))
out = run(**LIST); assert "CAN SEE AGAIN" in out and out.count(NEW) == 1 and D["list"]["during@gmail.com"] is True
ok("when Meta blocks the app the alert says a new token will not help, STOP replies still work, and no lead is lost")

# 35 end-of-day verification summary email: once per completed day, email-only, to Daniel@Bekavactrading.com, zero PII in seen.db
fresh()
yday = (datetime.now(lw.CHICAGO) - timedelta(days=1)).date()
tday = datetime.now(lw.CHICAGO).date()
y_ts1 = datetime(yday.year, yday.month, yday.day, 10, 15, 0, tzinfo=lw.CHICAGO).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+0000")
y_ts2 = datetime(yday.year, yday.month, yday.day, 22, 45, 0, tzinfo=lw.CHICAGO).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+0000")
t_ts = datetime(tday.year, tday.month, tday.day, 12, 0, 0, tzinfo=lw.CHICAGO).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+0000")
l1 = lead(2301, "Alice <One>", "alice.eod@gmail.com", ad="Lightning Ad 1"); l1["created_time"] = y_ts1
l2 = lead(2302, "Bob Two", "bob.eod@gmail.com", ad="Bankroll Ad 3"); l2["created_time"] = y_ts2
l3 = lead(2303, "Today Three", "today.eod@gmail.com", ad="Lightning Ad 1"); l3["created_time"] = t_ts
lt = lead(2304, "Tool Tester", "tool@example.com", ad=None); lt["created_time"] = y_ts1
S["leads"] = [l1, l2, l3]; S["tests"] = [lt]
EOD = dict(MAILENV, WELCOME_EMAIL="off", EOD_SUMMARY_EMAIL_TO="Daniel@Bekavactrading.com",
           EOD_SUMMARY_HOUR="0", EOD_SUMMARY_MINUTE="0")
out1 = run("check", **EOD)
assert out1.count(NEW) == 3 and "End-of-Day Lead Summary" not in out1
assert len(S["mail"]) == 1 and S["mail"][0][0] == "Daniel@Bekavactrading.com", S["mail"]
m, plain, html, _ = parts(S["mail"][0][1])
assert "(2 Leads)" in m["Subject"] and "Alice <One>" in plain and "bob.eod@gmail.com" in plain
assert "Today Three" not in plain and "Tool Tester" not in plain
assert "Alice &lt;One&gt;" in html and "&amp;middot;" not in html and "&middot;" in html
assert "end-of-day lead summary sent to Daniel@Bekavactrading.com" in log()
# Second check does not re-send
run("check", **EOD); assert len(S["mail"]) == 1
# seen.db still holds zero PII
raw = Path(home, "seen.db").read_bytes() + (Path(home, "seen.db-wal").read_bytes() if Path(home, "seen.db-wal").exists() else b"")
assert b"alice.eod@gmail.com" not in raw and b"Bob Two" not in raw
ok("end-of-day summary emails once per completed day to Daniel@Bekavactrading.com with all real leads for that day, email-only, HTML-safe, zero PII in seen.db")

# 36 end-of-day summary resilience: zero-lead day, SMTP failure retry, alerts.log fallback, preview & dry-run, doctor
fresh(); S["leads"] = []
run("check", **EOD)
assert len(S["mail"]) == 1 and "(0 Leads)" in parts(S["mail"][0][1])[0]["Subject"]
assert "No new Facebook leads were submitted" in parts(S["mail"][0][1])[1]
# SMTP outage retries next check and sends once restored
fresh(); lfb = lead(2401, "Fallback Player", "fb.eod@gmail.com", ad="Trailer Ad"); lfb["created_time"] = y_ts1
S["leads"] = [lfb]
o_fail = run("check", **dict(EOD, SMTP_PORT="1"))
assert "END-OF-DAY LEAD SUMMARY EMAIL FAILED" in o_fail and S["mail"] == []
# Now Meta stops returning the lead, forcing alerts.log fallback when SMTP returns
S["leads"] = []
run("check", **EOD)
assert len(S["mail"]) == 1 and "Fallback Player" in parts(S["mail"][0][1])[1] and "fb.eod@gmail.com" in parts(S["mail"][0][1])[1]
# CLI dry-run and preview do not overwrite last_eod_summary
dry = run("eod", **dict(EOD))
S["mail"] = []
r_dry = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), "eod", yday.isoformat(), "--dry-run"],
                       env=dict(BASE, LEAD_WATCHER_HOME=home, **EOD), capture_output=True, text=True)
assert r_dry.returncode == 0 and "Fallback Player" in r_dry.stdout and S["mail"] == []
r_prev = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), "eod", yday.isoformat(), "--preview"],
                        env=dict(BASE, LEAD_WATCHER_HOME=home, **EOD), capture_output=True, text=True)
assert r_prev.returncode == 0 and len(S["mail"]) == 1 and "[Preview]" in parts(S["mail"][0][1])[0]["Subject"]
assert "OK    end-of-day lead summary email goes to Daniel@Bekavactrading.com" in run("doctor", **EOD)
# Disabled mode sends nothing
fresh(); S["leads"] = [lfb]; run("check", **dict(EOD, EOD_SUMMARY_HOUR="24")); assert S["mail"] == []
ok("end-of-day summary handles 0-lead days, retries after SMTP failure, falls back to alerts.log, supports dry-run/preview/off, and reports in doctor")

# 37 encrypted ?p= prefill links in alerts & welcome emails + signup link health gate
fresh(); S["leads"] = [lead(2501, "Prefill Player", "prefill@gmail.com")]
V6 = dict(MAILENV, **LIST, PREFILL_LINK_API=f"http://127.0.0.1:{srv.server_port}/api/internal/lead-prefill-link",
          SIGNUP_HEALTH_URL=f"http://127.0.0.1:{srv.server_port}/signup-health-bad")
o_bad = run(**V6)
assert "SIGNUP LINK IS BROKEN" in o_bad and S["mail"] == [] and "Personal signup link: https://smarter.poker/i/ZG9YGMZ?p=ENC_TOKEN_" in o_bad
o_ok = run(**dict(V6, SIGNUP_HEALTH_URL=f"http://127.0.0.1:{srv.server_port}/signup-health-ok"))
assert len(S["mail"]) == 1 and "https://smarter.poker/i/ZG9YGMZ?p=ENC_TOKEN_" in parts(S["mail"][0][1])[1]
ok("personal encrypted ?p= prefill links appear in lead alerts and welcome emails; a broken signup link pauses welcome emails safely")

# 38 cross-system welcome_claim prevents duplicate welcome emails with World Hub webhook
fresh(); S["db"]["welcomed"].add("2601")
S["db"]["accounts"]["already@gmail.com"] = {"username": "already_joined", "is_vip": True}
S["leads"] = [lead(2601, "Webhook Already", "wh@gmail.com"), lead(2602, "Already Joined", "already@gmail.com"),
              lead(2603, "Brand Fresh", "fresh2603@gmail.com")]
run(**dict(MAILENV, **LIST))
assert [m[0] for m in S["mail"]] == ["fresh2603@gmail.com"], S["mail"]
ok("cross-system welcome_claim skips leads already emailed by World Hub or who already have an account")

# 39 automated 24h & 72h follow-up emails for non-converters (atomic claim, never doubles)
fresh()
S["db"]["followup_due"] = [
    {"lead_id": "2701", "email": "fu1@gmail.com", "full_name": "Pat Follow", "phone": "+15555550111", "stage": "24h"},
    {"lead_id": "2702", "email": "fu2@gmail.com", "full_name": "Sam Final", "phone": "+15555550112", "stage": "72h"},
]
FU = dict(MAILENV, **LIST, FOLLOWUP_EMAILS="on", FOLLOWUP_CHECK_MINUTES="0",
          PREFILL_LINK_API=f"http://127.0.0.1:{srv.server_port}/api/internal/lead-prefill-link")
run(**FU); run(**FU)
assert sorted(m[0] for m in S["mail"]) == ["fu1@gmail.com", "fu2@gmail.com"], S["mail"]
assert any("Quick Reminder, Pat" in parts(m[1])[0]["Subject"] and "?p=ENC_TOKEN_" in parts(m[1])[1] for m in S["mail"])
assert any("Final Reminder, Sam" in parts(m[1])[0]["Subject"] for m in S["mail"])
ok("24h and 72h non-converter follow-ups send once each with personal prefill links and atomic claims")

# 40 IMAP hard-bounce suppression + instant hot-lead reply alert (still strictly read-only IMAP)
fresh(); D = S["db"]; S["leads"] = [lead(2801, "Hot Lead", "hotlead@gmail.com"), lead(2802, "Bad Addr", "dead@gmial.com")]
run(**LIST)
dsn = (
    "From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\n"
    "To: Support@Smarter.Poker\r\n"
    "Subject: Delivery Status Notification (Failure)\r\n"
    "Content-Type: text/plain; charset=utf-8\r\n\r\n"
    "Address not found\r\nFinal-Recipient: rfc822; dead@gmial.com\r\n"
).encode()
S["inbox"] = [
    (21, dsn),
    (22, reply_mail("hotlead@gmail.com", "Re: Welcome To Smarter.Poker", "Hey how do I get the 25 chips?\nThanks!")),
    (23, reply_mail("stranger@gmail.com", "Hello", "Unrelated email")),
]
out_imap = run(**LIST)
assert D["list"]["dead@gmial.com"] is False and "dead@gmial.com" in D["bounced"]
assert "LEAD REPLIED TO EMAIL" in out_imap and "hotlead@gmail.com" in out_imap and "25 chips" in out_imap
assert "stranger@gmail.com" not in out_imap and D["replies"] == ["hotlead@gmail.com"]
writes = [c for c in S["imap_cmds"] if c.split(" ")[0] in ("SELECT", "STORE", "EXPUNGE", "COPY", "APPEND", "DELETE", "MOVE")]
assert writes == [] and "EXAMINE" in S["imap_cmds"]
ok("hard bounces are suppressed automatically and real replies from known leads trigger an instant alert without altering the inbox")

# 41 supercharged EOD email: live conversion + VIP + Meta ad spend + CSV attachment + weekly rollup + DAILY_REPORT_EMAIL=off
fresh(); D = S["db"]
l_conv = lead(2901, "Winner Player", "winner@gmail.com", ad="Lightning Ad 1"); l_conv["created_time"] = y_ts1; l_conv["ad_id"] = "9901"
l_pend = lead(2902, "Pending Player", "pending@gmail.com", ad="Lightning Ad 1"); l_pend["created_time"] = y_ts2; l_pend["ad_id"] = "9901"
S["leads"] = [l_conv, l_pend]
D["accounts"]["winner@gmail.com"] = {"username": "winner_ace", "is_vip": True}
S["insights"]["9901"] = [{"ad_id": "9901", "ad_name": "Lightning Ad 1", "spend": "10.00", "impressions": "200", "clicks": "12"}]
EOD_V6 = dict(EOD, **LIST, DAILY_REPORT_HOUR="0", DAILY_REPORT_EMAIL="off", NOTICE_EMAIL_TO="Daniel@Bekavactrading.com")
run("check", **EOD_V6)
# Strictly ONE email sent (EOD only; morning daily_report email suppressed by DAILY_REPORT_EMAIL=off)
assert len(S["mail"]) == 1 and S["mail"][0][0] == "Daniel@Bekavactrading.com", [x[0] for x in S["mail"]]
m, plain, html, _ = parts(S["mail"][0][1])
assert "100% RECONCILED" in plain and "Signed Up (Accounts): 1 / 2 (50.0%)" in plain and "VIP: 1" in plain
assert "Ad Spend: $10.00 | CPL: $5.00 | Cost/Signup: $10.00" in plain
assert "@winner_ace" in plain and "tel:+15555550100" in html and "sms:+15555550100" in html and "mailto:winner@gmail.com" in html
csv_parts = [p for p in m.walk() if p.get_content_type() == "text/csv"]
assert len(csv_parts) == 1 and csv_parts[0].get_filename() == f"smarter-poker-leads-{yday.isoformat()}.csv"
assert "winner_ace" in csv_parts[0].get_content()
# Weekly rollup flag works cleanly in CLI dry-run
r_wk = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), "eod", yday.isoformat(), "--dry-run", "--weekly"],
                      env=dict(BASE, LEAD_WATCHER_HOME=home, **EOD_V6), capture_output=True, text=True)
assert r_wk.returncode == 0 and "WEEKLY EXECUTIVE ROLLUP" in r_wk.stdout
ok("supercharged EOD email includes live conversions, VIP, Meta ad spend (CPL/CPS), reconciliation, tappable links, CSV attachment, weekly rollup, and strictly one daily email")

# 42 silent iMessage delivery failure (e.g. error 22 / remote user not registered) is caught via chat.db,
#    triggers automatic email fallback with lead details, keeps lead pending for retry, and alerts watchdog
fresh()
fake_chat_db = Path(home, "fake_chat.db")
fake_bin = Path(home, "fake_bin"); fake_bin.mkdir()
c_conn = sqlite3.connect(fake_chat_db)
c_conn.executescript("""
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, is_from_me INTEGER, is_sent INTEGER, is_delivered INTEGER, error INTEGER, service TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    INSERT INTO chat (ROWID, chat_identifier) VALUES (1, '+17088863172');
    INSERT INTO message (ROWID, is_from_me, is_sent, is_delivered, error, service) VALUES (10, 1, 1, 1, 0, 'iMessage');
    INSERT INTO chat_message_join (chat_id, message_id) VALUES (1, 10);
""")
c_conn.commit(); c_conn.close()
mode_file = Path(home, "imsg_mode.txt"); mode_file.write_text("fail22")
fake_osa = fake_bin / "osascript"
fake_osa.write_text(f"""#!{sys.executable}
import sqlite3, sys
from pathlib import Path
args = " ".join(sys.argv[1:])
if "service type = SMS" in args:
    sys.exit(1)
mode = Path({str(mode_file)!r}).read_text().strip()
conn = sqlite3.connect({str(fake_chat_db)!r})
nxt = (conn.execute("SELECT MAX(ROWID) FROM message").fetchone()[0] or 0) + 1
if mode == "fail22":
    conn.execute("INSERT INTO message (ROWID, is_from_me, is_sent, is_delivered, error, service) VALUES (?, 1, 0, 0, 22, 'iMessage')", (nxt,))
else:
    conn.execute("INSERT INTO message (ROWID, is_from_me, is_sent, is_delivered, error, service) VALUES (?, 1, 1, 1, 0, 'iMessage')", (nxt,))
conn.execute("INSERT INTO chat_message_join (chat_id, message_id) VALUES (1, ?)", (nxt,))
conn.commit(); conn.close()
""")
fake_osa.chmod(0o755)
S.update(leads=[lead(4201, "Missed Text Lead", "missed@gmail.com")], tests=[], mail=[])
imsg_env = dict(
    PATH=f"{fake_bin}:{os.environ.get('PATH', '')}",
    CHANNELS="imessage",
    IMESSAGE_TO="+17088863172",
    IMESSAGE_VERIFY="on",
    IMESSAGE_VERIFY_WAIT="1",
    IMESSAGE_EMAIL_FALLBACK="on",
    MESSAGES_DB=str(fake_chat_db),
    TWILIO_ENV_FILE="off",
    NOTICE_EMAIL_TO="owner@smarter.poker",
    SMTP_HOST="127.0.0.1",
    SMTP_PORT=MAILENV["SMTP_PORT"],
    SMTP_PASSWORD="pw",
    SMTP_INSECURE_TEST="yes",
)
run(**imsg_env)
row42 = sqlite3.connect(Path(home, "seen.db")).execute("SELECT status, delivered FROM seen WHERE lead_id='4201'").fetchone()
assert row42[0] == "pending", row42
deliv42 = json.loads(row42[1])
assert "imessage" not in deliv42 and "email_fallback" in deliv42, deliv42
subjects42 = [parts(x[1])[0]["Subject"] for x in S["mail"]]
assert any("text fallback" in s for s in subjects42), subjects42
assert any("LEAD ALERTS ARE NOT GETTING THROUGH" in s for s in subjects42), subjects42
fb_mail = [x[1] for x in S["mail"] if "text fallback" in parts(x[1])[0]["Subject"]][0]
assert "Missed Text Lead" in fb_mail and "Messages error 22" in fb_mail, fb_mail
# Watchdog also flags the chat.db error 22 via email notice
S["mail"].clear()
run("watchdog", **imsg_env)
wd_subjects = [parts(x[1])[0]["Subject"] for x in S["mail"]]
assert wd_subjects == ["TEXT ALERTS ARE NOT DELIVERING"], wd_subjects
# Once iMessage recovers (is_sent=1, error=0), the pending lead completes delivery without sending a second fallback email
S["mail"].clear()
mode_file.write_text("ok")
run(**imsg_env)
row42_after = sqlite3.connect(Path(home, "seen.db")).execute("SELECT status, delivered FROM seen WHERE lead_id='4201'").fetchone()
assert row42_after[0] == "alerted" and "imessage" in json.loads(row42_after[1]), row42_after
assert not any("text fallback" in parts(x[1])[0]["Subject"] for x in S["mail"]), S["mail"]
ok("silent iMessage failure (error 22) is caught via chat.db, sends one email fallback with lead details, alerts watchdog, and auto-retries on recovery")

# 43 Twilio SMS channel: verified delivery, carrier failure detection, per-check circuit breaker, and email fallback
fresh()
tw_state = {"mode": "ok", "posts": [], "polls": 0}
class FakeTwilio(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        body = parse_qs(self.rfile.read(n).decode("utf-8"))
        tw_state["posts"].append({k: v[0] for k, v in body.items()})
        self.send_response(201); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps({"sid": "SM_TEST_001", "status": "queued", "error_code": None}).encode())
    def do_GET(self):
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        if self.path.endswith("/Messages/SM_TEST_001.json"):
            tw_state["polls"] += 1
            if tw_state["mode"] == "ok":
                self.wfile.write(json.dumps({"sid": "SM_TEST_001", "status": "delivered", "error_code": None}).encode())
            else:
                self.wfile.write(json.dumps({"sid": "SM_TEST_001", "status": "undelivered", "error_code": 30034, "error_message": "Unregistered number"}).encode())
        else:
            self.wfile.write(json.dumps({"sid": "AC_TEST_SID", "status": "active"}).encode())
tw_srv = HTTPServer(("127.0.0.1", 0), FakeTwilio)
threading.Thread(target=tw_srv.serve_forever, daemon=True).start()
tw_base = f"http://127.0.0.1:{tw_srv.server_port}"
tw_secret = "TW_SUPER_SECRET_TOKEN_999999"
sms_env = dict(
    CHANNELS="sms",
    SMS_TO="+17088863172",
    TWILIO_ACCOUNT_SID="AC_TEST_SID",
    TWILIO_AUTH_TOKEN=tw_secret,
    TWILIO_PHONE_NUMBER="+15550005976",
    TWILIO_API_BASE=tw_base,
    TWILIO_ENV_FILE="off",
    SMS_VERIFY_WAIT="1",
    IMESSAGE_EMAIL_FALLBACK="on",
    NOTICE_EMAIL_TO="owner@smarter.poker",
    SMTP_HOST="127.0.0.1",
    SMTP_PORT=MAILENV["SMTP_PORT"],
    SMTP_PASSWORD="pw",
    SMTP_INSECURE_TEST="yes",
)
# 43a: happy path delivers via Twilio SMS with no fallback email and zero secret leakage
S.update(leads=[lead(4301, "SMS Happy Lead", "smshappy@gmail.com")], tests=[], mail=[])
run(**sms_env)
assert len(tw_state["posts"]) == 1 and tw_state["posts"][0]["To"] == "+17088863172"
assert "SMS Happy Lead" in tw_state["posts"][0]["Body"]
r43a = sqlite3.connect(Path(home, "seen.db")).execute("SELECT status, delivered FROM seen WHERE lead_id='4301'").fetchone()
assert r43a[0] == "alerted" and "sms" in json.loads(r43a[1]), r43a
assert not S["mail"]
assert tw_secret not in log()
# 43b: carrier failure trips circuit breaker after 1 POST for 2 leads, emails fallback for both, and retries on recovery
tw_state.update(mode="fail", posts=[], polls=0)
S.update(leads=[lead(4301, "SMS Happy Lead", "smshappy@gmail.com"),
                lead(4302, "SMS Fail One", "fail1@gmail.com"),
                lead(4303, "SMS Fail Two", "fail2@gmail.com")], mail=[])
run(**sms_env)
lead_posts = [p for p in tw_state["posts"] if "SMS Fail" in p["Body"]]
assert len(lead_posts) == 1, f"circuit breaker must stop after 1 failed lead POST, got {len(lead_posts)}"
fb_subs = [parts(x[1])[0]["Subject"] for x in S["mail"]]
assert sum("text fallback" in s for s in fb_subs) == 2, fb_subs
assert any("LEAD ALERTS ARE NOT GETTING THROUGH" in s for s in fb_subs), fb_subs
# Recovery delivers both pending leads via Twilio SMS with no duplicate fallback emails
tw_state.update(mode="ok", posts=[], polls=0)
S["mail"].clear()
run(**sms_env)
assert len(tw_state["posts"]) == 2, tw_state["posts"]
assert not any("text fallback" in parts(x[1])[0]["Subject"] for x in S["mail"])
tw_srv.shutdown()
ok("Twilio SMS channel verifies delivery, trips per-check circuit breaker on carrier failure, sends email fallback, never leaks secrets, and recovers cleanly")

# 44 delayed Twilio SID carrier-rejection audit + Twilio low-balance check + FAST_LEAD_FETCH
fresh()
tw2 = {"phase": "sent", "balance": "4.50"}
class FakeTwilioDelayed(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        self.rfile.read(n)
        self.send_response(201); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps({"sid": "SM_DELAY_001", "status": "queued", "error_code": None}).encode())
    def do_GET(self):
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        if self.path.endswith("/Balance.json"):
            self.wfile.write(json.dumps({"balance": tw2["balance"], "currency": "USD"}).encode())
        elif self.path.endswith("/Messages/SM_DELAY_001.json"):
            if tw2["phase"] == "sent":
                self.wfile.write(json.dumps({"sid": "SM_DELAY_001", "status": "sent", "error_code": None}).encode())
            else:
                self.wfile.write(json.dumps({"sid": "SM_DELAY_001", "status": "undelivered", "error_code": 30007, "error_message": "Carrier filtered"}).encode())
        else:
            self.wfile.write(json.dumps({"sid": "AC_TEST_SID", "status": "active"}).encode())
tw2_srv = HTTPServer(("127.0.0.1", 0), FakeTwilioDelayed)
threading.Thread(target=tw2_srv.serve_forever, daemon=True).start()
tw2_env = dict(
    CHANNELS="sms",
    SMS_TO="+17088863172",
    TWILIO_ACCOUNT_SID="AC_TEST_SID",
    TWILIO_AUTH_TOKEN="TW_TOK_44",
    TWILIO_PHONE_NUMBER="+15550005976",
    TWILIO_API_BASE=f"http://127.0.0.1:{tw2_srv.server_port}",
    TWILIO_ENV_FILE="off",
    SMS_VERIFY_WAIT="0",
    SMS_LOW_BALANCE_USD="10",
    FAST_LEAD_FETCH="on",
    IMESSAGE_EMAIL_FALLBACK="on",
    NOTICE_EMAIL_TO="owner@smarter.poker",
    SMTP_HOST="127.0.0.1",
    SMTP_PORT=MAILENV["SMTP_PORT"],
    SMTP_PASSWORD="pw",
    SMTP_INSECURE_TEST="yes",
)
S.update(leads=[lead(4401, "Delayed Carrier Lead", "delayed@gmail.com")], tests=[], mail=[])
run(**tw2_env)
assert not S["mail"]
# On next poll, carrier flips SM_DELAY_001 to undelivered (30007) -> delayed email fallback + owner notice fire
tw2["phase"] = "undelivered"
run(**tw2_env)
d_subs = [parts(x[1])[0]["Subject"] for x in S["mail"]]
assert any("delayed SMS fallback" in s for s in d_subs), d_subs
assert any("LEAD ALERTS ARE NOT GETTING THROUGH" in s for s in d_subs), d_subs
d_fb = [x[1] for x in S["mail"] if "delayed SMS fallback" in parts(x[1])[0]["Subject"]][0]
assert "Delayed Carrier Lead" in d_fb and "30007" in d_fb, d_fb
# Doctor flags low Twilio balance ($4.50 < $10.00) and passes once topped up ($25.00)
r_low = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), "doctor"],
                       env=dict(BASE, LEAD_WATCHER_HOME=home, **tw2_env), capture_output=True, text=True)
assert not r_low.stderr, r_low.stderr
assert "FIX   Twilio SMS balance is $4.50 USD" in r_low.stdout, r_low.stdout
tw2["balance"] = "25.00"
r_ok = subprocess.run([sys.executable, "-I", str(HERE / "lead_watcher.py"), "doctor"],
                      env=dict(BASE, LEAD_WATCHER_HOME=home, **tw2_env), capture_output=True, text=True)
assert not r_ok.stderr, r_ok.stderr
assert "OK    Twilio SMS balance is $25.00 USD" in r_ok.stdout, r_ok.stdout
tw2_srv.shutdown()
ok("delayed Twilio carrier rejection (30007) triggers email fallback on next poll, low Twilio balance is flagged by doctor, and FAST_LEAD_FETCH works cleanly")

# 45 Meta rate-limit (error 4 on HTTP 403) cooldown backoff, X-App-Usage capture, and zero extra /leads call on >=25 nested overlap
fresh()
rl_state = {"mode": "ok", "calls": [], "usage": '{"call_count":88,"total_cputime":10,"total_time":12}'}
big_leads = [lead(4500 + i, f"Lead {i}", f"lead{i}@gmail.com") for i in range(25)]
class FakeMetaRateLimit(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        rl_state["calls"].append(self.path)
        if rl_state["mode"] == "ratelimit":
            self.send_response(403)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-App-Usage", '{"call_count":100,"total_cputime":0,"total_time":15}')
            self.end_headers()
            self.wfile.write(json.dumps({"error": {"code": 4, "message": "(#4) Application request limit reached"}}).encode())
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("X-App-Usage", rl_state["usage"])
        self.end_headers()
        if "/me/accounts" in self.path:
            self.wfile.write(json.dumps({"data": [{"id": "P1", "access_token": "EAA" + "p" * 80}]}).encode())
        elif "/leadgen_forms" in self.path:
            self.wfile.write(json.dumps({"data": [{"id": "F1", "name": "V3", "status": "ACTIVE", "leads": {"data": big_leads}}]}).encode())
        elif "/test_leads" in self.path:
            self.wfile.write(json.dumps({"data": []}).encode())
        else:
            self.wfile.write(json.dumps({"data": big_leads}).encode())
rl_srv = HTTPServer(("127.0.0.1", 0), FakeMetaRateLimit)
threading.Thread(target=rl_srv.serve_forever, daemon=True).start()
rl_env = dict(GRAPH_BASE=f"http://127.0.0.1:{rl_srv.server_port}", PAGE_IDS="P1", FORM_ID="F1", FAST_LEAD_FETCH="on")
# First baseline run seeds seen.db with the 25 leads and records X-App-Usage = 88.0
run("baseline", **rl_env)
con = sqlite3.connect(Path(home) / "seen.db")
assert con.execute("SELECT value FROM state WHERE key='meta_usage_pct'").fetchone()[0] == "88.0"
# Second run with all 25 nested leads overlapping seen.db must NOT call /F1/leads at all!
rl_state["calls"].clear()
run("once", **rl_env)
assert not any("/F1/leads" in c for c in rl_state["calls"]), f"must not call per-form /leads when nested 25 overlap seen.db: {rl_state['calls']}"
# Meta error 4 on HTTP 403 triggers cooldown without immediate LEAD WATCHER IS BLIND, and next check skips Meta completely
rl_state["mode"] = "ratelimit"
rl_state["calls"].clear()
run("once", **rl_env)
assert "LEAD WATCHER IS BLIND" not in (Path(home) / "alerts.log").read_text() if (Path(home) / "alerts.log").exists() else True
assert con.execute("SELECT value FROM state WHERE key='meta_cooldown_until'").fetchone() is not None
rl_state["calls"].clear()
run("once", **rl_env)
assert len(rl_state["calls"]) == 0, f"cooldown must skip Meta API calls completely, got {rl_state['calls']}"
con.close()
rl_srv.shutdown()
ok("Meta error 4 (HTTP 403) enters cooldown without blind spam, skips API calls during cooldown, captures X-App-Usage, and avoids extra /leads calls on >=25 nested overlap")

# 46 v7.0: phone/typo quality badges, instant existing-player badge, real-time conversion alerts (seeded, no backlog blast, no dupes), and off-Mac sanitized backup (never .env)
fresh()
conv_state = {
    "status": {
        "4601": {"signed_up": True, "username": "oldplayer", "is_vip": False, "vip_tier": None},
        "4602": {"signed_up": False, "username": None, "is_vip": False, "vip_tier": None},
    }
}
class FakeLeadCaptureV7(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(n).decode() or "{}")
        act = body.get("action")
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        if act == "day_status":
            ids = body.get("p_lead_ids") or body.get("lead_ids") or []
            self.wfile.write(json.dumps({"result": {i: conv_state["status"].get(i, {}) for i in ids}}).encode())
        elif act == "stats":
            self.wfile.write(json.dumps({"result": {"leads": 2, "unsubscribed": 0}}).encode())
        else:
            self.wfile.write(json.dumps({"result": "added"}).encode())
lc_srv = HTTPServer(("127.0.0.1", 0), FakeLeadCaptureV7)
threading.Thread(target=lc_srv.serve_forever, daemon=True).start()
backup_dir = Path(home) / "offmac_archive"
v7_env = dict(
    SUPABASE_URL=f"http://127.0.0.1:{lc_srv.server_port}",
    SUPABASE_PUBLISHABLE_KEY="pk_test",
    LEAD_SYNC_KEY="k" * 40,
    LIST_SYNC="on",
    SMTP_INSECURE_TEST="yes",
    CONVERSION_ALERTS="on",
    CONVERSION_CHECK_MINUTES="1",
    BACKUP_ARCHIVE_DIR=str(backup_dir),
)
# Lead 4601 has typo email + intl phone + ALREADY SIGNED UP; Lead 4602 is new US phone
l4601 = lead(4601, "Intl Typo", "typo@gmal.com")
l4601["field_data"][2]["values"] = ["+639272728909"]
l4602 = lead(4602, "US Fresh", "fresh@gmail.com")
l4602["field_data"][2]["values"] = ["+17085551234"]
S.update(leads=[l4601, l4602], tests=[], mail=[])
run("check", **v7_env)
alog = (Path(home) / "alerts.log").read_text()
assert "[Intl Phone (+639...)]" in alog, alog
assert "email domain typo (gmal.com -> gmail.com?)" in alog, alog
assert "Account: ALREADY SIGNED UP (@oldplayer)" in alog, alog
assert "[US Phone]" in alog, alog
# First run seeded 4601 silently -> NO backlog LEAD SIGNED UP! blast
assert "LEAD SIGNED UP!" not in alog, alog
# Sanitized off-Mac backup exists with lead_watcher.py + seen.backup.db and NEVER copies .env or alerts.log
assert (backup_dir / "lead_watcher.py").is_file()
assert (backup_dir / "seen.backup.db").is_file()
assert not list(backup_dir.glob(".env*")), "MUST NEVER copy .env to off-Mac backup!"
assert not (backup_dir / "alerts.log").exists(), "MUST NEVER copy PII alerts.log to off-Mac backup!"
# Now 4602 signs up and upgrades to VIP -> triggers exactly ONE signup alert and ONE VIP alert
con = sqlite3.connect(Path(home) / "seen.db")
con.execute("DELETE FROM state WHERE key='last_conversion_check'")
con.commit()
conv_state["status"]["4602"] = {"signed_up": True, "username": "usfresh99", "is_vip": True, "vip_tier": "Monthly VIP"}
run("once", **v7_env)
alog2 = (Path(home) / "alerts.log").read_text()
assert alog2.count("LEAD SIGNED UP!") == 1 and "@usfresh99" in alog2, alog2
assert alog2.count("LEAD UPGRADED TO VIP!") == 1 and "Monthly VIP" in alog2, alog2
# Re-running conversion check does NOT duplicate either alert
con.execute("DELETE FROM state WHERE key='last_conversion_check'")
con.commit()
run("once", **v7_env)
alog3 = (Path(home) / "alerts.log").read_text()
assert alog3.count("LEAD SIGNED UP!") == 1 and alog3.count("LEAD UPGRADED TO VIP!") == 1
# A newly arriving lead that is ALREADY signed up shows Account: ALREADY SIGNED UP on the lead alert
# and does NOT also trigger a redundant LEAD SIGNED UP! conversion alert in the same run
l4603 = lead(4603, "Already Member", "member@gmail.com")
conv_state["status"]["4603"] = {"signed_up": True, "username": "existingpro", "is_vip": False, "vip_tier": None}
S.update(leads=[l4601, l4602, l4603])
con.execute("DELETE FROM state WHERE key='last_conversion_check'")
con.commit(); con.close()
run("once", **v7_env)
alog4 = (Path(home) / "alerts.log").read_text()
assert "Account: ALREADY SIGNED UP (@existingpro)" in alog4, alog4
assert alog4.count("LEAD SIGNED UP!") == 1, f"must not double-text LEAD SIGNED UP! for already-signed-up lead: {alog4}"
lc_srv.shutdown()
ok("v7.0 phone/typo quality badges, instant existing-player lookup (pre-upsert + no duplicate conversion text), real-time signup/VIP conversion alerts (seeded, zero dupes), and sanitized off-Mac backup (zero secrets) all pass")

# 47 Static AST undefined-name gate across lead_watcher.py & watchdog.py + EOD dry-run under CHANNELS=sms
import ast, builtins
for src_name in ("lead_watcher.py", "watchdog.py"):
    src_path = HERE / src_name
    tree = ast.parse(src_path.read_text(), filename=str(src_path))
    mod_names = set(dir(builtins)) | {"__file__", "__name__", "__doc__", "__package__"}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            mod_names.add(node.name)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for a in node.names:
                mod_names.add(a.asname or a.name.split(".")[0])
        elif isinstance(node, ast.Assign):
            for t in node.targets:
                for n in ast.walk(t):
                    if isinstance(n, ast.Name): mod_names.add(n.id)
    undef = []
    def _chk_fn(fn, outer):
        loc = set(outer)
        for a in fn.args.posonlyargs + fn.args.args + fn.args.kwonlyargs: loc.add(a.arg)
        if fn.args.vararg: loc.add(fn.args.vararg.arg)
        if fn.args.kwarg: loc.add(fn.args.kwarg.arg)
        def _col(nd):
            for ch in ast.iter_child_nodes(nd):
                if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    loc.add(ch.name); continue
                if isinstance(ch, ast.Name) and isinstance(ch.ctx, ast.Store): loc.add(ch.id)
                elif isinstance(ch, ast.ExceptHandler) and ch.name: loc.add(ch.name)
                elif isinstance(ch, (ast.Import, ast.ImportFrom)):
                    for a in ch.names: loc.add(a.asname or a.name.split(".")[0])
                elif isinstance(ch, ast.comprehension):
                    for n in ast.walk(ch.target):
                        if isinstance(n, ast.Name): loc.add(n.id)
                _col(ch)
        _col(fn)
        def _scn(nd, cv):
            for ch in ast.iter_child_nodes(nd):
                if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _chk_fn(ch, loc); continue
                if isinstance(ch, ast.Lambda):
                    lv = set(cv) | {a.arg for a in ch.args.args}
                    _scn(ch.body, lv); continue
                if isinstance(ch, ast.Name) and isinstance(ch.ctx, ast.Load):
                    if ch.id not in loc and ch.id not in cv:
                        undef.append(f"{src_name}:{ch.lineno} ({fn.name}): {ch.id}")
                _scn(ch, cv)
        _scn(fn, set())
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _chk_fn(node, mod_names)
    assert not undef, f"Undefined variable names found (potential NameError): {undef}"
# Also run EOD --dry-run explicitly with CHANNELS=sms + live Twilio balance mock + weekly rollup
fresh()
eod_tw_state = {"bal": "24.50", "msg_sid": "SM_EOD_SMS_1"}
class FakeTwilioEod(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        if "Balance.json" in self.path:
            self.wfile.write(json.dumps({"balance": eod_tw_state["bal"], "currency": "USD"}).encode())
        else:
            self.wfile.write(json.dumps({"sid": eod_tw_state["msg_sid"], "status": "sent", "error_code": None}).encode())
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.send_response(201); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps({"sid": eod_tw_state["msg_sid"], "status": "queued", "error_code": None}).encode())
eod_tw_srv = HTTPServer(("127.0.0.1", 0), FakeTwilioEod)
threading.Thread(target=eod_tw_srv.serve_forever, daemon=True).start()
eod_sms_env = dict(
    CHANNELS="sms", SMS_TO="+17088863172",
    TWILIO_ACCOUNT_SID="AC_eod_test", TWILIO_AUTH_TOKEN="tok_eod_test", TWILIO_PHONE_NUMBER="+15550001111",
    TWILIO_API_BASE=f"http://127.0.0.1:{eod_tw_srv.server_port}", TWILIO_ENV_FILE="off",
    NOTICE_EMAIL_TO="owner@smarter.poker", SMTP_INSECURE_TEST="yes",
)
S.update(leads=[lead(4701, "EOD SMS Lead", "eodsms@gmail.com")], tests=[], mail=[])
run("once", **eod_sms_env)
# Zero-PII invariant: pending_sms_sids in seen.db must NEVER store the lead's name, email, or phone!
raw_db = Path(home, "seen.db").read_bytes() + (Path(home, "seen.db-wal").read_bytes() if Path(home, "seen.db-wal").exists() else b"")
assert b"EOD SMS Lead" not in raw_db and b"eodsms@gmail.com" not in raw_db and b"5555550100" not in raw_db, "seen.db leaked PII in pending_sms_sids!"
eod_chi_day = RECENT_UTC.astimezone(lw.CHICAGO).date().isoformat()
r_eod_sms = subprocess.run(
    [sys.executable, "-I", str(HERE / "lead_watcher.py"), "eod", "--dry-run", "--weekly", eod_chi_day],
    env=dict(BASE, LEAD_WATCHER_HOME=home, **eod_sms_env),
    capture_output=True, text=True,
)
eod_tw_srv.shutdown()
assert r_eod_sms.returncode == 0 and not r_eod_sms.stderr, (r_eod_sms.returncode, r_eod_sms.stderr)
assert "EOD SMS Lead" in r_eod_sms.stdout, r_eod_sms.stdout
assert "Texted (SMS): 1 / 1" in r_eod_sms.stdout, r_eod_sms.stdout
assert "Alert: Texted" in r_eod_sms.stdout, r_eod_sms.stdout
assert "Twilio SMS balance: $24.50 USD." in r_eod_sms.stdout, r_eod_sms.stdout
assert "(+17088863172)." in r_eod_sms.stdout, r_eod_sms.stdout
assert "WEEKLY EXECUTIVE ROLLUP" in r_eod_sms.stdout, r_eod_sms.stdout
assert lw._welcome_label("skipped (has_account)", None) == "Skipped (has account)"
ok("static AST undefined-name scan passes, EOD SMS+weekly+Twilio-balance counts Texted (SMS) accurately, pending_sms_sids stores zero PII, and welcome skip reasons are explicit")

# 48 signup_link_problem sends a bot-identified User-Agent (zero /i/ZG9YGMZ click inflation) and eod_summary failure never promotes lead_watcher.good.py
ua_seen = []
class FakeUaCheck(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        ua_seen.append(self.headers.get("User-Agent", ""))
        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")
ua_srv = HTTPServer(("127.0.0.1", 0), FakeUaCheck)
threading.Thread(target=ua_srv.serve_forever, daemon=True).start()
cfg_ua = dict(lw.DEFAULTS, SIGNUP_HEALTH_CHECK="on", SIGNUP_HEALTH_URL=f"http://127.0.0.1:{ua_srv.server_port}/i/ZG9YGMZ")
assert lw.signup_link_problem(cfg_ua) is None
ua_srv.shutdown()
assert ua_seen and "bot" in ua_seen[0].lower() and lw.VERSION in ua_seen[0], ua_seen
ok("signup_link_problem sends a versioned bot User-Agent so /i/ZG9YGMZ click_count is never inflated")

# 49 v7.3 selftest passes under FAST_LEAD_FETCH=on (even right after a recent test_leads check)
fresh()
S.update(leads=[lead(4901, "Existing Real", "real49@gmail.com")], tests=[lead(4902, "Old Test", "t@fb.com", ad=None)])
run("once", FAST_LEAD_FETCH="on")
st_out = run("selftest", FAST_LEAD_FETCH="on")
assert "Lead watcher self-test PASSED" in st_out and "SELF-TEST PASSED" in (Path(home) / "selftest_result.txt").read_text(), st_out
ok("selftest succeeds under FAST_LEAD_FETCH=on even immediately after a normal check")

# 50 v7.3 welcome_unclaim releases DB claim on SMTP failure so lead retries cleanly instead of permanently burning claim
fresh()
S.update(leads=[lead(5001, "Retry Welcome", "retry50@gmail.com")], tests=[], mail=[])
db_env = dict(MAILENV, SUPABASE_URL=f"http://127.0.0.1:{srv.server_port}", SUPABASE_PUBLISHABLE_KEY="pk", LEAD_SYNC_KEY=SYNC_KEY, LIST_SYNC="on")
run("once", **dict(db_env, SMTP_PORT="1"))
assert S["mail"] == [] and "5001" not in S["db"]["welcomed"], f"failed SMTP must unclaim 5001, got {S['db']['welcomed']}"
run("once", **db_env)
assert [m[0] for m in S["mail"]] == ["retry50@gmail.com"], S["mail"]
ok("SMTP failure calls welcome_unclaim so leads retry cleanly when mail recovers instead of burning the claim")

# 51 v7.3 IMAP hardening: multi-line STOP + HTML-only STOP honored, 4xx delay DSN never permanently suppresses, checks.log masks email PII
ml_stop = email.message_from_bytes(reply_mail("ml@example.com", "Re: Welcome", "Hi there,\nPlease unsubscribe me from these emails."), policy=email.policy.default)
assert lw.wants_stop(ml_stop) is True
html_stop = email.message_from_string("From: h@example.com\r\nSubject: Re: Hi\r\nMIME-Version: 1.0\r\nContent-Type: text/html\r\n\r\n<div>Hello</div><div>Please remove me</div>", policy=email.policy.default)
assert lw.wants_stop(html_stop) is True
delay_dsn = email.message_from_string("From: mailer-daemon@mx.example\r\nSubject: Delivery Status Notification (Delay)\r\nContent-Type: text/plain\r\n\r\nAction: delayed\r\nStatus: 4.4.1\r\nFinal-Recipient: rfc822; validlead@gmail.com\r\nDelivery is delayed, will keep trying.\r\n", policy=email.policy.default)
assert lw.extract_bounced_email(delay_dsn, "mailer-daemon@mx.example") is None
hard_dsn = email.message_from_string("From: mailer-daemon@mx.example\r\nSubject: Delivery Status Notification (Failure)\r\nContent-Type: text/plain\r\n\r\nAction: failed\r\nStatus: 5.1.1\r\nFinal-Recipient: rfc822; deadaddr@gmail.com\r\n550 User unknown.\r\n", policy=email.policy.default)
assert lw.extract_bounced_email(hard_dsn, "mailer-daemon@mx.example") == "deadaddr@gmail.com"
assert "secret@gmail.com" not in lw._mask_email("secret@gmail.com") and "@gmail.com" in lw._mask_email("secret@gmail.com")
ok("multi-line and HTML-only STOP opt-outs work, 4xx delay DSNs never suppress valid leads, and checks.log masks emails")

# 52 v7.3 parse_alert_log_lead strips quality badges from Phone, last_check_time ignores WATCHDOG/skipped lines and respects CST/CDT fold
fresh()
Path(home, "alerts.log").write_text("[lead 5201] logged now\nName: Intl Lead\nPhone: +441234567890 [Intl Phone (+441...)]\nEmail: intl@example.com\nAd: Ad X\n\n")
prev_home = lw.HOME
lw.HOME = Path(home)
try:
    parsed_log = lw.parse_alert_log_lead("5201")
    assert parsed_log["phone"] == "+441234567890", parsed_log
    Path(home, "checks.log").write_text(
        "2026-11-01 01:30:00 CST | ok | forms 1 | leads found 0 | new 0 | alerted 0\n"
        "2026-11-01 01:35:00 CST | skipped: the previous check is still running\n"
        "2026-11-01 01:40:00 CST | WATCHDOG: test\n"
    )
    lct = lw.last_check_time()
    assert lct is not None and lct.minute == 30 and lct.fold == 1, lct
finally:
    lw.HOME = prev_home
ok("parse_alert_log_lead strips phone quality badges, and last_check_time handles DST CST fold=1 while ignoring WATCHDOG/skipped lines")

# 53 v7.3 personal_signup_url called once per lead (cached for welcome email)
fresh()
S.update(leads=[lead(5301, "Once Mint", "once53@gmail.com")], tests=[], mail=[])
run("once", **dict(db_env, PREFILL_LINK_API=f"http://127.0.0.1:{srv.server_port}/api/internal/lead-prefill-link"))
assert S["prefill_calls"] == 1, f"expected exactly 1 prefill call (cached for welcome), got {S['prefill_calls']}"
ok("personal_signup_url is minted once per lead (cached across SMS alert and welcome email)")

print(f"\nALL {len(passed)} GROUPS PASSED")
