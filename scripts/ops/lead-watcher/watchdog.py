#!/usr/bin/env python3
"""Independent watchdog for the Smarter Poker lead watcher.

Deliberately a separate, tiny program: if lead_watcher.py is ever damaged or a bad version is
installed, this still runs, puts the last known good version back, and texts the owner.
It reads only local files and never contacts Meta.
"""
import base64
import hashlib
import json
import os
import py_compile
import shutil
import smtplib
import ssl
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, formatdate
from pathlib import Path

HOME = Path(os.environ.get("LEAD_WATCHER_HOME") or Path(__file__).resolve().parent)
MAIN, GOOD = HOME / "lead_watcher.py", HOME / "lead_watcher.good.py"
STATE = HOME / "watchdog2_state.json"


def settings():
    cfg = {
        "CHANNELS": "mac",
        "IMESSAGE_TO": "",
        "SMS_TO": "",
        "TWILIO_ACCOUNT_SID": "",
        "TWILIO_AUTH_TOKEN": "",
        "TWILIO_PHONE_NUMBER": "",
        "TWILIO_ENV_FILE": "/Users/smarter.poker/Documents/.env",
        "TWILIO_API_BASE": "https://api.twilio.com",
        "NOTICE_EMAIL_TO": "",
        "SMTP_HOST": "mail.privateemail.com",
        "SMTP_PORT": "465",
        "SMTP_USER": "Support@Smarter.Poker",
        "SMTP_PASSWORD": "",
        "SMTP_INSECURE_TEST": "",
    }
    try:
        for line in (HOME / ".env").read_text().splitlines():
            s = line.strip()
            if "=" in s and not s.startswith("#"):
                k, v = s.split("=", 1)
                cfg[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    for k in tuple(cfg.keys()):
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    return cfg


def _send_twilio_sms(cfg, body):
    to_num = (cfg.get("SMS_TO") or cfg.get("IMESSAGE_TO") or "").strip()
    if not to_num:
        return
    sid = (cfg.get("TWILIO_ACCOUNT_SID") or "").strip()
    tok = (cfg.get("TWILIO_AUTH_TOKEN") or "").strip()
    frm = (cfg.get("TWILIO_PHONE_NUMBER") or "").strip()
    env_file = (cfg.get("TWILIO_ENV_FILE") or "").strip()
    if env_file.lower() in ("off", "none", "false"):
        env_file = ""
    if (not (sid and tok and frm)) and env_file and Path(env_file).exists():
        try:
            for line in Path(env_file).read_text().splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k == "TWILIO_ACCOUNT_SID" and not sid:
                    sid = v
                elif k == "TWILIO_AUTH_TOKEN" and not tok:
                    tok = v
                elif k == "TWILIO_PHONE_NUMBER" and not frm:
                    frm = v
        except OSError:
            pass
    if not (sid and tok and frm):
        return
    base = (cfg.get("TWILIO_API_BASE") or "https://api.twilio.com").rstrip("/")
    auth = base64.b64encode(f"{sid}:{tok}".encode("utf-8")).decode("ascii")
    payload = urllib.parse.urlencode({"From": frm, "To": to_num, "Body": body}).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/2010-04-01/Accounts/{sid}/Messages.json",
        data=payload,
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20):
            pass
    except Exception:
        pass


def _send_email_fallback(cfg, title, body):
    to_addr = (cfg.get("NOTICE_EMAIL_TO") or "").strip()
    pw = (cfg.get("SMTP_PASSWORD") or "").strip()
    if not (to_addr and pw):
        return
    m = EmailMessage()
    m["From"] = formataddr(("Smarter.Poker Lead Watchdog", cfg.get("SMTP_USER") or "Support@Smarter.Poker"))
    m["To"] = to_addr
    m["Subject"] = title
    m["Date"] = formatdate(localtime=True)
    m.set_content(body)
    host = cfg.get("SMTP_HOST") or "mail.privateemail.com"
    try:
        port = int(cfg.get("SMTP_PORT") or 465)
    except ValueError:
        port = 465
    try:
        if cfg.get("SMTP_INSECURE_TEST") == "yes" and host in ("127.0.0.1", "localhost"):
            with smtplib.SMTP(host, port, timeout=20) as s:
                s.send_message(m)
        else:
            with smtplib.SMTP_SSL(host, port, timeout=20, context=ssl.create_default_context()) as s:
                s.login(cfg.get("SMTP_USER") or "Support@Smarter.Poker", pw)
                s.send_message(m)
    except Exception:
        pass


def tell(title, body):
    cfg = settings()
    with open(HOME / "checks.log", "a") as f:
        f.write(f"{datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')} | WATCHDOG: {title}: {body}\n")
    chans = [c.strip() for c in cfg["CHANNELS"].split(",") if c.strip()]
    if "stdout" in chans:
        print(f"--- {title} ---\n{body}\n")
    def osa(lines, *args):
        cmd = ["osascript"]
        for l in lines:
            cmd += ["-e", l]
        try:
            subprocess.run(cmd + list(args), check=True, capture_output=True, timeout=30)
        except Exception:
            pass
    if "mac" in chans:
        osa(["on run argv", 'display notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"',
             "end run"], body, title)
    if "sms" in chans:
        _send_twilio_sms(cfg, f"{title}\n{body}")
    if "imessage" in chans and cfg["IMESSAGE_TO"]:
        osa(["on run argv", 'tell application "Messages"', "set svc to 1st account whose service type = iMessage",
             "send (item 1 of argv) to participant (item 2 of argv) of svc", "end tell", "end run"],
            f"{title}\n{body}", cfg["IMESSAGE_TO"])
    _send_email_fallback(cfg, title, body)


def compiles(path):
    try:
        with tempfile.TemporaryDirectory() as d:
            py_compile.compile(str(path), cfile=os.path.join(d, "x.pyc"), doraise=True)
        return True
    except Exception:
        return False


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def roll_back(why):
    """Put the last known good program back. Returns True if it did."""
    if not GOOD.exists() or not compiles(GOOD) or sha(GOOD) == sha(MAIN):
        return False
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    if MAIN.exists():
        shutil.copy(MAIN, HOME / f"lead_watcher.broken-{stamp}.py")
    tmp = HOME / "lead_watcher.restore.tmp"
    shutil.copy(GOOD, tmp)
    os.replace(tmp, MAIN)
    tell("LEAD WATCHER REPAIRED ITSELF",
         f"{why} The last known good version has been put back and lead alerts continue. "
         f"The faulty copy was kept as lead_watcher.broken-{stamp}.py for Claude to look at.")
    return True


def main():
    try:
        st = json.loads(STATE.read_text())
    except (OSError, ValueError):
        st = {}
    now = datetime.now(timezone.utc)

    def quiet(key, hours=6):
        last = st.get(key)
        if last and now - datetime.fromisoformat(last) < timedelta(hours=hours):
            return True
        st[key] = now.isoformat()
        return False

    err = HOME / "errors.log"
    err_size = err.stat().st_size if err.exists() else 0
    grew = err_size > st.get("err_size", 0)
    st["err_size"] = err_size

    if not MAIN.exists() or not compiles(MAIN):
        if not roll_back("The lead watcher program file was damaged."):
            if not quiet("told_damaged"):
                tell("LEAD WATCHER PROGRAM IS DAMAGED",
                     "The program file is damaged and there is no good copy to put back. Leads are NOT alerting. "
                     "Ask Claude to reinstall it.")
    elif grew and roll_back("The newest version of the lead watcher was crashing."):
        pass
    else:
        # Program is intact: let it judge whether its own checks have stalled.
        try:
            r = subprocess.run([sys.executable, str(MAIN), "watchdog"], capture_output=True, text=True, timeout=120)
            if r.stdout:
                print(r.stdout, end="")
            if r.returncode != 0 and not roll_back("The lead watcher could not run its own health check."):
                if not quiet("told_failing"):
                    tell("LEAD WATCHER PROGRAM ERRORS", "Its health check is failing. Run install.sh; if it "
                         "continues, ask Claude and mention errors.log.")
        except subprocess.TimeoutExpired:
            if not quiet("told_timeout"):
                tell("LEAD WATCHER HEALTH CHECK TIMED OUT",
                     "The lead watcher health check hung for over 120 seconds. Check the Mac Studio or re-run install.sh.")
    STATE.write_text(json.dumps(st))
    return 0


if __name__ == "__main__":
    sys.exit(main())
