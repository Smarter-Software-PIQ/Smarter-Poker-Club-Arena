#!/usr/bin/env python3
"""Smarter Poker lead watcher (version 2).

Watches every Meta Instant Form on the Page and alerts exactly once per new lead.
Standard library only. Everything it keeps is inside this folder.

  python3 lead_watcher.py check       what the schedule runs: a check, housekeeping, a pause, a second check
  python3 lead_watcher.py once        one single check
  python3 lead_watcher.py watchdog    separate schedule: texts you if the checks have stopped or are crashing
  python3 lead_watcher.py doctor      plain-language health check (token, Meta access, settings)
  python3 lead_watcher.py selftest    create a fake test lead, prove it alerts once, clean up
  python3 lead_watcher.py baseline    mark leads already on the form as seen, no alerts
  python3 lead_watcher.py show        print the seen list and the recent check log
  python3 lead_watcher.py eod         preview or send the end-of-day lead summary email

Files:
  seen.db          lead ID, submitted time, ad name, delivery status. No names, emails or phones.
  alerts.log       the alerts themselves, deleted automatically after PURGE_DAYS.
  checks.log       one line per check.
  selftest_result.txt   result of the last self-test.
  .env             settings and secrets (permissions 600).

Meta rule enforced in code: every request is a read (GET) except creating and deleting
TEST leads during a self-test. Nothing here can touch campaigns, ads, budgets or forms.
"""
import base64
import csv
import email as email_lib
import email.policy
import fcntl
import imaplib
import io
import hashlib
import json
import os
import re
import shutil
import smtplib
import sqlite3
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid, parseaddr
from html import escape as html_escape
from pathlib import Path
from zoneinfo import ZoneInfo

VERSION = "7.4"
HOME = Path(os.environ.get("LEAD_WATCHER_HOME") or Path(__file__).resolve().parent)
CHICAGO = ZoneInfo("America/Chicago")
OVERLAP_HOURS = 72
BLIND_AFTER_FAILURES = 3
BLIND_REPEAT_HOURS = 24
APP_BLOCKED_SUBCODE = 5258005     # Meta has blocked the whole app; a new token does not help
RATE_LIMIT_CODES = {4, 17, 32, 613, 80001}
ACCESS_ERROR_CODES = {10, 100, 102, 190, 200, 283, 294}
TOKEN_SHAPE = re.compile(r"EAA[A-Za-z0-9]{60,600}")
EMAIL_SHAPE = re.compile(r"[A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9.\-]{1,253}\.[A-Za-z]{2,24}")
REQUIRED_PERMISSIONS = ("ads_management", "leads_retrieval", "pages_manage_ads", "pages_manage_metadata",
                        "pages_read_engagement", "pages_show_list")
THROWAWAY_DOMAINS = ("mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "yopmail.com",
                     "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com", "maildrop.cc")
EMAIL_DOMAIN_TYPOS = {
    "gmal.com": "gmail.com", "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gnail.com": "gmail.com",
    "gmail.co": "gmail.com", "gmaill.com": "gmail.com", "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com",
    "yahoo.co": "yahoo.com", "hotmal.com": "hotmail.com", "hotmial.com": "hotmail.com",
    "outlok.com": "outlook.com", "iclod.com": "icloud.com", "icloud.co": "icloud.com", "aol.co": "aol.com",
}
NEVER_EMAIL_DOMAINS = ("example.com", "example.org", "example.net", "test.com", "fb.com", "facebook.com")

DEFAULTS = {
    "META_TOKEN": "",
    "FORM_ID": "1049630888175929",
    "PAGE_IDS": "1426450423895828,61596956500163",
    "GRAPH_BASE": "https://graph.facebook.com/v25.0",
    "CHANNELS": "mac",                 # comma list of: mac, imessage, sms, email, stdout
    "IMESSAGE_TO": "",
    "SMS_TO": "",                      # recipient for Twilio SMS (falls back to IMESSAGE_TO if blank)
    "TWILIO_ACCOUNT_SID": "",          # optional override (otherwise read from TWILIO_ENV_FILE)
    "TWILIO_AUTH_TOKEN": "",           # optional override (otherwise read from TWILIO_ENV_FILE)
    "TWILIO_PHONE_NUMBER": "",         # optional override (otherwise read from TWILIO_ENV_FILE)
    "TWILIO_ENV_FILE": "/Users/smarter.poker/Documents/.env",
    "TWILIO_API_BASE": "https://api.twilio.com",
    "SMS_VERIFY_WAIT": "4",            # seconds to poll Twilio status for immediate carrier failure
    "SMS_LOW_BALANCE_USD": "10",       # warn when Twilio balance drops below this amount
    "TEXT_ALERT_DELAY_SECONDS": "0",   # delay (seconds) from receipt before texting owner (0 = immediate; 300 = 5 min)
    "REQUIRE_ACCOUNT_FOR_OWNER_SMS": "off",   # on: hold owner SMS until lead creates a Smarter.Poker account
    "PLAYER_BRIDGE_SMS": "off",               # on: auto-text unconverted US leads their prefilled 1-tap signup link
    "PLAYER_BRIDGE_SMS_DELAY_SECONDS": "60",  # seconds to wait before texting player (skip if they finished 1-click signup)
    "PLAYER_BRIDGE_FOLLOWUP_SMS": "off",      # on: 1-time 2h reminder SMS (9am-8pm CT only) if still no account
    "FAST_LEAD_FETCH": "off",          # on: single-call /{page}/leadgen_forms?fields=...,leads.limit(25){...}
    "EXTRA_CHECKS_PER_RUN": "1",       # number of follow-up polls spaced by SECOND_CHECK_AFTER inside one check run
    "IMESSAGE_VERIFY": "on",           # verify Messages.app actually delivered via chat.db (catch error 22 etc.)
    "IMESSAGE_VERIFY_WAIT": "8",       # seconds to wait for Messages.app to confirm sent or error
    "IMESSAGE_EMAIL_FALLBACK": "on",   # email full lead details once if text delivery fails
    "MESSAGES_DB": "",                 # optional chat.db override (default ~/Library/Messages/chat.db)
    "SECOND_CHECK_AFTER": "150",       # seconds; 0 turns the second check off
    "PURGE_DAYS": "30",
    "DAILY_REPORT_HOUR": "8",
    "SELFTEST_EVERY_DAYS": "30",       # 0 turns the automatic monthly self-test off
    "SELFTEST_WAIT": "10",
    # Welcome email to the lead. Stays OFF until WELCOME_EMAIL=on AND a mailbox password AND a logo.
    "WELCOME_EMAIL": "off",
    "SMTP_HOST": "mail.privateemail.com",
    "SMTP_PORT": "465",
    "SMTP_USER": "Support@Smarter.Poker",
    "SMTP_PASSWORD": "",
    "SMTP_INSECURE_TEST": "",
    "LOGO_FILE": "logo.png",           # the official Smarter.Poker logo, embedded in the email itself
    "ALERT_EMAIL_TO": "",
    "NOTICE_EMAIL_TO": "",
    "EOD_SUMMARY_EMAIL_TO": "",        # once-a-day verification summary email (falls back to NOTICE_EMAIL_TO)
    "EOD_SUMMARY_HOUR": "0",           # 0 = 12:05 AM Central for the completed day; 1-23 = same-day hour; 24 = off
    "EOD_SUMMARY_MINUTE": "5",
    "EOD_INCLUDE_AD_SPEND": "on",      # read-only GET /{ad_id}/insights daily spend for EOD & weekly ROI
    "DAILY_REPORT_EMAIL": "on",        # set off so EOD is strictly the one daily email (errors still email)
    "PREFILL_LINK_API": "",            # POST endpoint minting encrypted ?p= signup links via x-lead-key
    "SIGNUP_HEALTH_CHECK": "on",       # verify SIGNUP_URL returns HTTP 200 before sending lead emails
    "SIGNUP_HEALTH_URL": "",           # optional override for local test stand-ins
    "FOLLOWUP_EMAILS": "off",          # 24h & 72h follow-up emails for leads who have not signed up yet
    "FOLLOWUP_CHECK_MINUTES": "30",
    "CONVERSION_ALERTS": "off",        # real-time SMS to owner when a recent lead signs up or upgrades to VIP
    "CONVERSION_CHECK_MINUTES": "15",
    "KINGS_CLUB_LEAD_FEED_API": "https://smarter.poker/api/internal/kings-club-lead-feed",
    "WEBSITE_SIGNUP_ALERTS": "off",    # off by default: owner SMS is for Facebook ad leads only (signups roll into EOD summary)
    "WEBSITE_SIGNUP_CHECK_MINUTES": "2",
    "FUNNEL_WATCHDOG_ALERTS": "on",    # rate-limited (6h) alerts for broken creatives, silent spend, or CAPI failures
    "META_AD_ACCOUNT_ID": "act_2138826413405736",
    "BACKUP_ARCHIVE_DIR": "",          # optional off-Mac/SSD2 dir for sanitized code + seen.db backup (never .env)
    "REPLY_ALERTS": "on",              # instant text alert when a known lead replies to Support@Smarter.Poker
    "DOH_BASE": "https://dns.google/resolve",
    # Marketing list: each real lead is added to the Smarter.Poker email list in the database.
    "LIST_SYNC": "on",
    "SUPABASE_URL": "",
    "SUPABASE_PUBLISHABLE_KEY": "",
    "LEAD_SYNC_KEY": "",               # secret that unlocks only the three lead-capture database functions
    "IMAP_HOST": "mail.privateemail.com",
    "IMAP_PORT": "993",
    "STOP_CHECK_MINUTES": "15",   # used once a day to confirm the domain's anti-spam records             # system notices (never lead details) also go here by email              # used by the optional "email" alert channel
    "SIGNUP_URL": "https://smarter.poker/i/ZG9YGMZ",
    "POSTAL_ADDRESS": "",
}


class AccessError(Exception):
    pass


class TransientError(Exception):
    pass


class RateLimitError(TransientError):
    """Meta Graph API rate-limit (codes 4, 17, 32, 613, 80001). Never a revoked token; requires cooldown."""
    pass


_META_USAGE = {"max_pct": 0.0, "updated_at": None}


def _record_meta_usage(headers):
    """Parse Meta X-App-Usage / X-Page-Usage / X-Business-Use-Case-Usage headers for adaptive throttling."""
    if not headers:
        return
    peak = 0.0
    for hname in ("X-App-Usage", "X-Page-Usage"):
        raw = headers.get(hname)
        if not raw:
            continue
        try:
            d = json.loads(raw)
            for k in ("call_count", "total_cputime", "total_time"):
                peak = max(peak, float(d.get(k) or 0))
        except Exception:
            pass
    buc = headers.get("X-Business-Use-Case-Usage")
    if buc:
        try:
            parsed = json.loads(buc)
            for entries in parsed.values():
                if isinstance(entries, list):
                    for item in entries:
                        if isinstance(item, dict):
                            for k in ("call_count", "total_cputime", "total_time"):
                                peak = max(peak, float(item.get(k) or 0))
        except Exception:
            pass
    if peak > 0:
        _META_USAGE["max_pct"] = peak
        _META_USAGE["updated_at"] = now().isoformat()


class WelcomeTemplateError(Exception):
    """The welcome email failed its own quality check, so it was not sent."""


MAIL_SYSTEM_ERRORS = (smtplib.SMTPAuthenticationError, smtplib.SMTPConnectError, smtplib.SMTPServerDisconnected,
                      smtplib.SMTPHeloError, ssl.SSLError, ConnectionError, TimeoutError, OSError)


# ---------------------------------------------------------------- settings

def normalize_token(raw):
    """Root-cause fix for the 'pasted five times' failure: strip junk, collapse exact repeats."""
    t = re.sub(r"\s+", "", raw or "").strip("'\"")
    for n in range(12, 1, -1):
        if len(t) % n == 0 and t[: len(t) // n] * n == t:
            t = t[: len(t) // n]
            break
    return t


def token_problem(token):
    if not token:
        return "no access token installed yet"
    if not TOKEN_SHAPE.fullmatch(token):
        return (f"the saved token does not look like a Meta token (it is {len(token)} characters "
                f"and {'starts' if token.startswith('EAA') else 'does not start'} with EAA); "
                f"it was probably pasted wrong, so generate it again and re-run install.sh")
    return None


def load_config():
    cfg = dict(DEFAULTS)
    env_file = HOME / ".env"
    spare = HOME / "backups" / "env.backup"
    if (not env_file.exists() or not env_file.read_text().strip()) and spare.exists():
        shutil.copy(spare, env_file)            # the settings file vanished: put the last good copy back
        os.chmod(env_file, 0o600)
        log_check("settings file was missing and has been restored from the daily backup")
    if env_file.exists() and (env_file.stat().st_mode & 0o777) != 0o600:
        os.chmod(env_file, 0o600)               # keep the secrets private even if something loosened it
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                cfg[k.strip()] = v.strip().strip('"').strip("'")
    for k in DEFAULTS:
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    cfg["META_TOKEN"] = normalize_token(cfg["META_TOKEN"])
    return cfg


def as_int(cfg, key):
    try:
        return int(cfg[key])
    except (TypeError, ValueError):
        return int(DEFAULTS[key])


def now():
    return datetime.now(timezone.utc)


def chicago(dt):
    return dt.astimezone(CHICAGO).strftime("%a %b %-d, %Y %-I:%M:%S %p %Z")


def log_check(text):
    path = HOME / "checks.log"
    with open(path, "a") as f:
        f.write(f"{now().astimezone(CHICAGO).strftime('%Y-%m-%d %H:%M:%S %Z')} | {text}\n")
    try:
        if path.stat().st_size > 2_000_000:
            path.write_text("\n".join(path.read_text().splitlines()[-10000:]) + "\n")
    except OSError:
        pass


# ---------------------------------------------------------------- Meta

def _request(method, url, token, params=None):
    data = None
    if params and method == "GET":
        url = url + ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    elif params:
        data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(url, data=data, method=method)
    if "access_token=" not in url:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            _record_meta_usage(r.headers)
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        _record_meta_usage(getattr(e, "headers", None))
        try:
            err = json.loads(e.read().decode()).get("error", {})
        except Exception:
            err = {}
        code, msg = err.get("code"), err.get("message", f"HTTP {e.code}")
        text = f"Meta error {code}: {msg}" if code else f"Meta answered HTTP {e.code}"
        if code in RATE_LIMIT_CODES or e.code == 429:
            raise RateLimitError(text)
        if err.get("error_subcode") == APP_BLOCKED_SUBCODE:
            text += (" Meta has blocked the whole \"Smarter Poker Lead Alerts\" app, so a new token will NOT fix it. "
                     "Sign in at developers.facebook.com as Daniel: the usual cause is \"Account confirmation needed\" "
                     "(click Confirm Account, enter the emailed code). If not, see the app's Required Actions. Until then, see leads in Meta Business Suite, Leads Center.")
        if code in ACCESS_ERROR_CODES or e.code in (401, 403):
            raise AccessError(text)
        raise TransientError(text)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise TransientError(f"could not reach Meta ({e.__class__.__name__})")


def graph_get(url, token, params=None):
    return _request("GET", url, token, params)


def graph_test_lead_write(method, cfg, token, lead_id=None, params=None):
    """The ONLY non-read call in this program, and it can only touch TEST leads."""
    if method == "POST" and lead_id is None:
        return _request("POST", f"{cfg['GRAPH_BASE']}/{cfg['FORM_ID']}/test_leads", token, params)
    if method == "DELETE" and lead_id and str(lead_id).isdigit():
        listed = {l["id"] for l in fetch_test_leads(cfg, token)}
        if str(lead_id) not in listed:
            raise RuntimeError("refused: that ID is not a test lead on this form")
        return _request("DELETE", f"{cfg['GRAPH_BASE']}/{lead_id}", token)
    raise RuntimeError("refused: only test leads may be created or deleted")


def page_token(cfg):
    try:
        data = graph_get(f"{cfg['GRAPH_BASE']}/me/accounts", cfg["META_TOKEN"],
                         {"fields": "id,access_token", "limit": 100}).get("data", [])
    except RateLimitError:
        raise
    except TransientError:
        return cfg["META_TOKEN"]
    wanted = {p.strip() for p in cfg["PAGE_IDS"].split(",") if p.strip()}
    for page in data:
        if page.get("id") in wanted and page.get("access_token"):
            return page["access_token"]
    if len(data) == 1 and data[0].get("access_token"):
        return data[0]["access_token"]
    return cfg["META_TOKEN"]


LEAD_FIELDS = "id,created_time,ad_id,ad_name,adset_id,form_id,field_data"


def _phone_sha256(phone):
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) == 10:
        digits = "1" + digits
    if not (7 <= len(digits) <= 15):
        return None
    return hashlib.sha256(digits.encode("utf-8")).hexdigest()


def _mask_email(addr):
    addr = (addr or "").strip().lower()
    if "@" not in addr:
        return "(invalid)"
    local, domain = addr.split("@", 1)
    h = hashlib.sha256(addr.encode("utf-8")).hexdigest()[:8]
    return f"{local[:1]}***@{domain}#{h}"


def _paged(url, token, params):
    out = []
    for _ in range(200):
        page = graph_get(url, token, params)
        out.extend(page.get("data", []))
        url, params = page.get("paging", {}).get("next"), None
        if not url:
            break
    return out


def discover_forms(cfg, token, db=None):
    """Every lead form on the Page, asked fresh on each check, so a new form is watched without any setting
    (Dec 18, 2026: ads moved to a "V2" form and its leads were missed because one form ID was fixed here).
    Returns (form IDs, problem or None). If Meta will not list the forms, the remembered ones are used."""
    known = [cfg["FORM_ID"]] + (json.loads(get_state(db, "known_forms", "[]")) if db else [])
    found, listed, problem = {}, False, None
    for pid in [p.strip() for p in cfg["PAGE_IDS"].split(",") if p.strip()]:
        try:
            for f in _paged(f"{cfg['GRAPH_BASE']}/{pid}/leadgen_forms", token, {"fields": "id,name,status", "limit": 100}):
                found[f["id"]] = f.get("name") or f["id"]
            listed = True
        except RateLimitError:
            raise
        except (AccessError, TransientError) as e:
            problem = problem or str(e)     # one of the two page IDs is a profile and can never list forms
    ids = list(dict.fromkeys(known + list(found)))
    if db and set(ids) - set(known):
        log_check("now also watching lead form: " + ", ".join(found[i] for i in ids if i not in known))
        set_state(db, "known_forms", json.dumps(ids))
    return ids, None if listed else (problem or "no Page ID is set")


def fetch_all_leads(cfg, token, since, db=None, cache=None):
    """Leads from every form. One unreadable form never hides the others; if none can be read, raises.
    When FAST_LEAD_FETCH=on, expands nested leads.limit(25) directly on /{page}/leadgen_forms so all
    forms are discovered and read in a single Meta Page API call (falling back per-form only when
    all 25 nested leads are unseen and newer than `since`).
    Returns (leads, form IDs, problems)."""
    if cfg.get("FAST_LEAD_FETCH", "off").lower() == "on":
        known = [cfg["FORM_ID"]] + (json.loads(get_state(db, "known_forms", "[]")) if db else [])
        all_pids = [p.strip() for p in cfg["PAGE_IDS"].split(",") if p.strip()]
        pids = all_pids
        used_cached_pids = False
        if len(all_pids) > 1:
            cached_valid = cache.get("valid_page_ids") if cache else None
            if not cached_valid and db is not None:
                raw_vp = get_state(db, "valid_page_ids")
                raw_vp_at = get_state(db, "valid_page_ids_at")
                if raw_vp and raw_vp_at:
                    try:
                        if now() - datetime.fromisoformat(raw_vp_at) < timedelta(hours=24):
                            parsed_vp = [p for p in json.loads(raw_vp) if p in all_pids]
                            if parsed_vp:
                                cached_valid = parsed_vp
                    except Exception:
                        pass
            if cached_valid:
                pids = cached_valid
                used_cached_pids = True
        found, nested, listed, problem, ok_pids = {}, {}, False, None, []
        fields = f"id,name,status,leads_count,leads.limit(25){{{LEAD_FIELDS}}}"

        def _fetch_pids(target_pids):
            nonlocal listed, problem
            for pid in target_pids:
                try:
                    batch = list(_paged(f"{cfg['GRAPH_BASE']}/{pid}/leadgen_forms", token, {"fields": fields, "limit": 50}))
                    any_nested = any(isinstance(f.get("leads"), dict) and isinstance(f["leads"].get("data"), list) for f in batch)
                    for f in batch:
                        fid = f["id"]
                        found[fid] = f.get("name") or fid
                        # When Meta omits 'leads' on an empty form (leads_count == 0 or sibling forms had nested leads),
                        # treat it as 0 leads without hammering /{fid}/leads.
                        if isinstance(f.get("leads"), dict) and isinstance(f["leads"].get("data"), list):
                            nested[fid] = f["leads"]["data"]
                        elif f.get("leads_count") == 0 or any_nested:
                            nested[fid] = []
                    listed = True
                    ok_pids.append(pid)
                except RateLimitError:
                    raise
                except (AccessError, TransientError) as e:
                    problem = problem or str(e)

        _fetch_pids(pids)
        if not ok_pids and used_cached_pids:
            # Cached valid_page_ids failed: fall back to all configured PAGE_IDS immediately.
            _fetch_pids([p for p in all_pids if p not in pids])
            used_cached_pids = False
        if ok_pids and len(all_pids) > 1 and not used_cached_pids:
            if cache is not None:
                cache["valid_page_ids"] = ok_pids
            if db is not None:
                set_state(db, "valid_page_ids", json.dumps(ok_pids))
                set_state(db, "valid_page_ids_at", now().isoformat())
        ids = list(dict.fromkeys(known + list(found)))
        if db and set(ids) - set(known):
            log_check("now also watching lead form: " + ", ".join(found[i] for i in ids if i not in known))
            set_state(db, "known_forms", json.dumps(ids))
        problems = [f"could not list the Page's lead forms ({problem})"] if not listed else []
        leads, errors = {}, []
        for fid in ids:
            if fid in nested and len(nested[fid]) < 25:
                for l in nested[fid]:
                    if since is None or parse_time(l["created_time"]) > since:
                        leads[l["id"]] = l
                continue
            if fid in nested:
                # If the oldest of the 25 is already <= since, OR any of the 25 is already in seen.db,
                # the 25-lead window already bridges cleanly into our seen history: ZERO extra API calls!
                oldest = min((parse_time(l["created_time"]) for l in nested[fid] if l.get("created_time")), default=None)
                overlaps_seen = False
                if db is not None and nested[fid]:
                    nids = [l["id"] for l in nested[fid] if l.get("id")]
                    if nids:
                        ph = ",".join("?" for _ in nids)
                        overlaps_seen = db.execute(f"SELECT 1 FROM seen WHERE lead_id IN ({ph}) LIMIT 1", nids).fetchone() is not None
                if overlaps_seen or (since is not None and oldest is not None and oldest <= since):
                    for l in nested[fid]:
                        if since is None or parse_time(l["created_time"]) > since:
                            leads[l["id"]] = l
                    continue
            try:
                for l in fetch_form_leads(cfg, token, since, fid):
                    leads[l["id"]] = l
            except RateLimitError:
                raise
            except (AccessError, TransientError) as e:
                if fid in nested:
                    for l in nested[fid]:
                        if since is None or parse_time(l["created_time"]) > since:
                            leads[l["id"]] = l
                else:
                    errors.append(e)
                    problems.append(f"could not read lead form {fid} ({e})")
        if ids and len(errors) == len(ids):
            raise errors[0]
        return list(leads.values()), ids, problems

    ids, problem = discover_forms(cfg, token, db)
    problems = [f"could not list the Page's lead forms ({problem})"] if problem else []
    leads, errors = {}, []
    for fid in ids:
        try:
            for l in fetch_form_leads(cfg, token, since, fid):
                leads[l["id"]] = l
        except RateLimitError:
            raise
        except (AccessError, TransientError) as e:
            errors.append(e)
            problems.append(f"could not read lead form {fid} ({e})")
    if len(errors) == len(ids):
        raise errors[0]
    return list(leads.values()), ids, problems


def fetch_form_leads(cfg, token, since, form_id=None):
    params = {"fields": LEAD_FIELDS, "limit": 100}
    if since:
        params["filtering"] = json.dumps(
            [{"field": "time_created", "operator": "GREATER_THAN", "value": int(since.timestamp())}])
    return _paged(f"{cfg['GRAPH_BASE']}/{form_id or cfg['FORM_ID']}/leads", token, params)


def fetch_test_leads(cfg, token, form_id=None):
    return _paged(f"{cfg['GRAPH_BASE']}/{form_id or cfg['FORM_ID']}/test_leads", token,
                  {"fields": LEAD_FIELDS, "limit": 100})


def parse_time(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%S%z")


def lead_fields(lead):
    f = {x.get("name", ""): ", ".join(x.get("values") or []) for x in lead.get("field_data", [])}
    name = f.get("full_name") or " ".join(x for x in (f.get("first_name"), f.get("last_name")) if x)
    return {"name": name.strip(), "email": (f.get("email") or "").strip(),
            "phone": (f.get("phone_number") or f.get("phone") or "").strip()}


KNOWN_LEAD_FORM_NAMES = {
    "2058182951513122": "Smarter Poker Player Form V4",
    "1175032342182015": "Smarter Poker Signup Lead Form V3",
    "1628937595585683": "Smarter Poker Signup Lead Form V2",
    "1049630888175929": "Smarter Poker Signup Lead Form",
}
CONTACT_FIELD_NAMES = frozenset({
    "full_name", "first_name", "last_name", "email", "phone_number", "phone",
})


def lead_form_label(lead):
    """Human-readable name of the completed Facebook Lead Form."""
    explicit = str(lead.get("form_name") or "").strip()
    if explicit:
        return explicit
    fid = str(lead.get("form_id") or "").strip()
    if fid in KNOWN_LEAD_FORM_NAMES:
        return KNOWN_LEAD_FORM_NAMES[fid]
    return f"Facebook Lead Form ({fid})" if fid else "Facebook Lead Form"


def lead_profile_summary(lead):
    """Extract all custom Lead Form qualifying answers (Form V4, Form V3, and any future custom questions)."""
    parts = []
    handled = set()
    raw_items = []
    for x in (lead.get("field_data") or []):
        name = str(x.get("name") or "").strip()
        val = ", ".join(str(v) for v in (x.get("values") or []) if str(v).strip()).strip()
        if name and val:
            raw_items.append((name, name.lower(), val))
    raw = {low: val for _, low, val in raw_items}

    rm = raw.get("do_you_play_poker_online_for_real_money?", "")
    if rm:
        handled.add("do_you_play_poker_online_for_real_money?")
        low = rm.lower().replace("_", " ")
        if "regularly" in low:
            parts.append("Real Money: Yes, Regularly")
        elif "sometimes" in low:
            parts.append("Real Money: Yes, Sometimes")
        elif "free" in low or low.startswith("no"):
            parts.append("Real Money: No, Free Games Only")
        else:
            parts.append(f"Real Money: {rm.replace('_', ' ').title()}")

    freq = raw.get("how_often_do_you_play_poker_online?", "")
    if freq:
        handled.add("how_often_do_you_play_poker_online?")
        low = freq.lower().replace("_", " ")
        if "daily" in low:
            parts.append("Frequency: Daily")
        elif "week" in low:
            parts.append("Frequency: Few Times/Wk")
        elif "month" in low:
            parts.append("Frequency: Few Times/Mo")
        elif "rarely" in low:
            parts.append("Frequency: Rarely")
        else:
            parts.append(f"Frequency: {freq.replace('_', ' ').title()}")

    has_acct_q = raw.get("do_you_already_have_a_smarter.poker_account?", "")
    if has_acct_q:
        handled.add("do_you_already_have_a_smarter.poker_account?")
        clean_ans = re.sub(r"\bi\b", "I", has_acct_q.replace("_", " ").strip())
        if clean_ans and clean_ans[0].islower():
            clean_ans = clean_ans[0].upper() + clean_ans[1:]
        parts.append(f"Has SP Account?: {clean_ans}")

    # Capture any other custom question dynamically so no form answer is ever silently dropped
    for orig_name, low_name, val in raw_items:
        if low_name in CONTACT_FIELD_NAMES or low_name in handled:
            continue
        q_label = orig_name.replace("_", " ").strip()
        if q_label and q_label[0].islower():
            q_label = q_label[0].upper() + q_label[1:]
        a_label = val.replace("_", " ").strip()
        if a_label and a_label[0].islower():
            a_label = a_label[0].upper() + a_label[1:]
        parts.append(f"{q_label}: {a_label}")

    return " | ".join(parts)


def looks_like_test(lead):
    f = lead_fields(lead)
    blob = f"{f['name']} {f['email']}".lower()
    return "<test lead" in blob or "test player fake" in blob or f["email"].lower().endswith("@example.com")


def lead_quality_badge(lead):
    """Short phone-region / quality badge for quick triage on incoming lead SMS."""
    f = lead_fields(lead)
    raw = f["phone"].strip()
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return "No Phone"
    if (len(digits) == 10 and not raw.startswith("+")) or (len(digits) == 11 and digits.startswith("1")):
        return "US Phone"
    if raw.startswith("+") and not raw.startswith("+1"):
        return f"Intl Phone ({raw[:4]}...)"
    if len(digits) < 10:
        return "Short/Invalid Phone"
    return "Intl/Other Phone"


def lead_flags(lead):
    """Things worth a second look before you call. Flag only: a lead is never dropped."""
    f, flags = lead_fields(lead), []
    digits = re.sub(r"\D", "", f["phone"])
    if f["phone"] and (len(digits) < 10 or len(set(digits[-7:])) == 1):
        flags.append("phone number looks wrong")
    if f["email"] and not EMAIL_SHAPE.fullmatch(f["email"]):
        flags.append("email address looks wrong")
    elif f["email"]:
        dom = f["email"].rsplit("@", 1)[-1].lower()
        if dom in THROWAWAY_DOMAINS:
            flags.append("throwaway email address")
        elif dom in EMAIL_DOMAIN_TYPOS:
            flags.append(f"email domain typo ({dom} -> {EMAIL_DOMAIN_TYPOS[dom]}?)")
    if f["name"] and (re.search(r"\d", f["name"]) or len(f["name"]) < 3):
        flags.append("name looks made up")
    return flags


def is_hot_lead(lead):
    """True for Form V4 leads who play online poker for real money regularly and daily / few times a week."""
    raw = {(x.get("name") or "").lower(): ", ".join(x.get("values") or []).strip().lower().replace("_", " ")
           for x in (lead.get("field_data") or [])}
    rm = raw.get("do_you_play_poker_online_for_real_money?", "")
    freq = raw.get("how_often_do_you_play_poker_online?", "")
    return ("regularly" in rm) and ("daily" in freq or "week" in freq)


def format_alert(lead, is_test=False, retry=False, note="", signup_url="", account_status="", account_created_now=False):
    f = lead_fields(lead)
    ad = lead.get("ad_name") or (f"ad ID {lead['ad_id']}" if lead.get("ad_id") else "not provided by Meta")
    hot = (not is_test) and is_hot_lead(lead)
    if is_test:
        head = "TEST LEAD, NOT A REAL PLAYER"
    elif account_created_now and hot:
        head = "HOT REAL-MONEY PLAYER - ACCOUNT CREATED!"
    elif account_created_now:
        head = "NEW KINGS CLUB ACCOUNT CREATED!"
    elif account_status:
        head = "SMARTER POKER LEAD (ALREADY SIGNED UP)"
    elif hot:
        head = "HOT LEAD - REAL-MONEY REGULAR PLAYER (NEW SMARTER POKER LEAD)"
    else:
        head = "NEW SMARTER POKER LEAD"
    flags = lead_flags(lead)
    badge = lead_quality_badge(lead)
    profile = "" if is_test else lead_profile_summary(lead)
    form_lbl = lead_form_label(lead)
    if account_created_now and account_status:
        account_line = f"Account: {account_status}"
    elif account_status:
        account_line = f"Account: {account_status} (skip cold signup text)"
    else:
        account_line = "Account: Not created yet (no Smarter.Poker account found)"
    return "\n".join([
        head + (" (resent after a failed delivery)" if retry else ""),
        f"Form: Completed ({form_lbl})",
        f"Name: {f['name'] or '(no name given)'}",
        f"Phone: {f['phone'] or '(no phone given)'}" + (f" [{badge}]" if not is_test else ""),
        f"Email: {f['email'] or '(no email given)'}",
        f"Time: {chicago(parse_time(lead['created_time']))}",
        f"Ad: {ad}",
    ] + ([f"Answers: {profile}"] if profile else [])
      + ([account_line] if not is_test else [])
      + ([f"Check: {'; '.join(flags)}"] if flags and not is_test else [])
      + ([note] if note else [])
      + ([f"Personal signup link: {signup_url}"] if signup_url and not is_test else [])
      + [f"Lead ID {lead['id']}"])


# ---------------------------------------------------------------- delivery

def osascript(lines, *args):
    cmd = ["osascript"]
    for line in lines:
        cmd += ["-e", line]
    subprocess.run(cmd + list(args), check=True, capture_output=True, timeout=30)


def _messages_db_path(cfg):
    raw = (cfg.get("MESSAGES_DB") or "").strip()
    return Path(raw) if raw else (Path.home() / "Library" / "Messages" / "chat.db")


def _messages_recipient_needle(recipient):
    s = (recipient or "").strip()
    if "@" in s:
        return s.lower()
    digits = re.sub(r"\D+", "", s)
    return digits[-10:] if len(digits) >= 10 else s


def _messages_latest_outgoing(db_path, recipient):
    """Read-only lookup of the latest outgoing message to recipient in macOS Messages chat.db.
    Returns (rowid, is_sent, is_delivered, error, service) or None if unavailable."""
    if not db_path or not db_path.exists():
        return None
    needle = _messages_recipient_needle(recipient)
    if not needle:
        return None
    conn = None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        row = conn.execute(
            "SELECT m.ROWID, COALESCE(m.is_sent, 0), COALESCE(m.is_delivered, 0), "
            "COALESCE(m.error, 0), COALESCE(m.service, '') "
            "FROM message m "
            "JOIN chat_message_join cmj ON cmj.message_id = m.ROWID "
            "JOIN chat c ON c.ROWID = cmj.chat_id "
            "WHERE m.is_from_me = 1 AND lower(c.chat_identifier) LIKE ? "
            "ORDER BY m.ROWID DESC LIMIT 1",
            (f"%{needle}%",),
        ).fetchone()
        return row
    except sqlite3.Error:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _messages_error_label(code):
    if code == 22:
        return "Messages error 22 (recipient not registered on iMessage)"
    return f"Messages error {code}"


def _verify_messages_delivery(db_path, recipient, before_rowid, wait_seconds):
    """Wait for Messages.app to settle the outgoing row after osascript returns.
    Returns (ok, reason). osascript exits 0 before IDS rejects with error 22, so
    reading chat.db is the only reliable proof that the text actually left the Mac."""
    deadline = time.monotonic() + max(0.2, float(wait_seconds))
    last = None
    while True:
        row = _messages_latest_outgoing(db_path, recipient)
        if row and row[0] > before_rowid:
            last = row
            _, is_sent, is_delivered, err, _ = row
            if err != 0:
                return False, _messages_error_label(err)
            if is_sent or is_delivered:
                return True, ""
        if time.monotonic() >= deadline:
            break
        time.sleep(0.35)
    if last is None:
        return False, "Messages did not record an outgoing message"
    return False, "Messages did not confirm delivery (still unsent)"


def _send_messages_service(service_type, body, recipient):
    osascript(["on run argv", 'tell application "Messages"',
               f"set svc to 1st account whose service type = {service_type}",
               "send (item 1 of argv) to participant (item 2 of argv) of svc",
               "end tell", "end run"], body, recipient)


def _messages_db_readable(db_path):
    """True only when chat.db exists AND this process actually has permission to read it
    (launchd processes without macOS Full Disk Access see exists()=True but sqlite3 raises)."""
    if not db_path or not db_path.exists():
        return False
    conn = None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        conn.execute("SELECT 1 FROM message LIMIT 1").fetchone()
        return True
    except sqlite3.Error:
        return False
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def _twilio_creds(cfg):
    """Load Twilio credentials from cfg or TWILIO_ENV_FILE (read-only, never logged or copied)."""
    sid = (cfg.get("TWILIO_ACCOUNT_SID") or "").strip()
    tok = (cfg.get("TWILIO_AUTH_TOKEN") or "").strip()
    frm = (cfg.get("TWILIO_PHONE_NUMBER") or "").strip()
    env_file = (cfg.get("TWILIO_ENV_FILE") or "").strip()
    if (not (sid and tok and frm)) and env_file and env_file.lower() not in ("off", "none", "false") and Path(env_file).exists():
        try:
            for line in Path(env_file).read_text().splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k == "TWILIO_ACCOUNT_SID" and not sid:
                    sid = v
                elif k == "TWILIO_AUTH_TOKEN" and not tok:
                    tok = v
                elif k == "TWILIO_PHONE_NUMBER" and not frm:
                    frm = v
        except OSError:
            pass
    return sid, tok, frm


MAX_TWILIO_SMS_BODY = 1550
_TWILIO_TOLL_FREE_RE = re.compile(r"^\+1(800|833|844|855|866|877|888)\d{7}$")


def _truncate_sms_body(body, max_len=MAX_TWILIO_SMS_BODY):
    """Ensure SMS body stays strictly below Twilio's 1,600-character limit (prevents error 21617)."""
    text = str(body or "")
    if len(text) <= max_len:
        return text
    suffix = "\n... (truncated for SMS)"
    return text[: max(0, max_len - len(suffix))].rstrip() + suffix


def _validate_twilio_destination(to_number, from_number=""):
    """Reject fictional NANP 555 test numbers and non-NANP destinations from US toll-free senders."""
    raw = str(to_number or "").strip()
    digits = re.sub(r"\D", "", raw)
    if not digits or digits.startswith("0") or len(digits) < 10 or len(digits) > 15:
        raise RuntimeError("Twilio SMS rejected locally (invalid phone number)")
    if len(set(digits)) == 1:
        raise RuntimeError("Twilio SMS rejected locally (invalid repeated-digit phone number)")
    if len(digits) == 10:
        e164 = f"+1{digits}"
    elif len(digits) == 11 and digits.startswith("1"):
        e164 = f"+{digits}"
    else:
        e164 = f"+{digits}"
    if e164.startswith("+1"):
        if len(e164) != 12:
            raise RuntimeError("Twilio SMS rejected locally (invalid NANP phone number)")
        npa, nxx, line = e164[2:5], e164[5:8], e164[8:12]
        if npa[0] < "2" or nxx[0] < "2" or npa == "555" or (nxx == "555" and "0100" <= line <= "0199"):
            raise RuntimeError("Twilio SMS rejected locally (fictional or invalid NANP number)")
    if from_number and _TWILIO_TOLL_FREE_RE.match(str(from_number).strip()) and not e164.startswith("+1"):
        raise RuntimeError("Twilio SMS rejected locally (US toll-free sender cannot text non-NANP destination)")
    return e164


def _twilio_send(cfg, to_number, body):
    """Send carrier SMS via Twilio REST API and verify acceptance (plus brief delivery poll)."""
    sid, tok, frm = _twilio_creds(cfg)
    if not (sid and tok and frm):
        raise RuntimeError("Twilio SMS requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER")
    if not to_number:
        raise RuntimeError("SMS_TO (or IMESSAGE_TO) is not set")
    dest = _validate_twilio_destination(to_number, frm)
    safe_body = _truncate_sms_body(body)
    base = (cfg.get("TWILIO_API_BASE") or "https://api.twilio.com").rstrip("/")
    auth = base64.b64encode(f"{sid}:{tok}".encode("utf-8")).decode("ascii")
    payload = urllib.parse.urlencode({"From": frm, "To": dest, "Body": safe_body}).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/2010-04-01/Accounts/{sid}/Messages.json",
        data=payload,
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            msg = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            err_body = json.loads(e.read().decode("utf-8", "replace"))
            code = err_body.get("code")
            emsg = err_body.get("message") or e.reason
            detail = f"code {code}: {emsg}" if code else str(emsg)
        except Exception:
            detail = f"HTTP {e.code} {e.reason}"
        raise RuntimeError(f"Twilio SMS rejected ({detail})") from None
    except Exception as e:
        raise RuntimeError(f"Twilio SMS network error ({e.__class__.__name__})") from None

    msid = msg.get("sid")
    status = str(msg.get("status") or "").lower()
    err_code = msg.get("error_code")
    err_msg = msg.get("error_message")
    if not msid or err_code is not None or status in ("failed", "undelivered"):
        raise RuntimeError(f"Twilio SMS {status or 'failed'} (code {err_code}: {err_msg or 'unknown'})")

    delivered_confirmed = (status == "delivered")
    try:
        wait_s = float(cfg.get("SMS_VERIFY_WAIT") or 4)
    except ValueError:
        wait_s = 4.0
    if wait_s > 0 and not delivered_confirmed:
        deadline = time.monotonic() + wait_s
        while time.monotonic() < deadline:
            time.sleep(min(1.5, max(0.1, deadline - time.monotonic())))
            greq = urllib.request.Request(
                f"{base}/2010-04-01/Accounts/{sid}/Messages/{msid}.json",
                headers={"Authorization": f"Basic {auth}"},
                method="GET",
            )
            try:
                with urllib.request.urlopen(greq, timeout=15) as gr:
                    g = json.loads(gr.read().decode("utf-8"))
                gstatus = str(g.get("status") or "").lower()
                gerr = g.get("error_code")
                gmsg = g.get("error_message")
                if gerr is not None or gstatus in ("failed", "undelivered"):
                    raise RuntimeError(f"Twilio SMS {gstatus} (code {gerr}: {gmsg or 'undelivered'})")
                if gstatus == "delivered":
                    delivered_confirmed = True
                    break
            except RuntimeError:
                raise
            except Exception:
                break
    return msid, delivered_confirmed


def _twilio_balance(cfg):
    """Returns (balance_float, currency) or (None, error_str)."""
    sid, tok, _ = _twilio_creds(cfg)
    if not (sid and tok):
        return None, "Twilio credentials missing"
    base = (cfg.get("TWILIO_API_BASE") or "https://api.twilio.com").rstrip("/")
    auth = base64.b64encode(f"{sid}:{tok}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        f"{base}/2010-04-01/Accounts/{sid}/Balance.json",
        headers={"Authorization": f"Basic {auth}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            d = json.loads(resp.read().decode("utf-8"))
        return float(d["balance"]), str(d.get("currency") or "USD")
    except Exception as e:
        return None, f"could not read Twilio balance ({e.__class__.__name__})"


def audit_pending_sms_sids(cfg, db):
    """Re-check Twilio SIDs that were still 'sent'/'queued' after the initial 4s poll so delayed
    carrier rejections (e.g. 30007 / 30034) trigger an automatic email fallback and owner alert."""
    raw = get_state(db, "pending_sms_sids")
    if not raw:
        return
    try:
        items = json.loads(raw)
    except ValueError:
        set_state(db, "pending_sms_sids", None)
        return
    if not items:
        return
    sid, tok, _ = _twilio_creds(cfg)
    if not (sid and tok):
        return
    base = (cfg.get("TWILIO_API_BASE") or "https://api.twilio.com").rstrip("/")
    auth = base64.b64encode(f"{sid}:{tok}".encode("utf-8")).decode("ascii")
    kept, cutoff = {}, now() - timedelta(minutes=30)
    for lead_id, info in items.items():
        msid = info.get("sid")
        sent_at = info.get("at")
        if not msid:
            continue
        try:
            greq = urllib.request.Request(
                f"{base}/2010-04-01/Accounts/{sid}/Messages/{msid}.json",
                headers={"Authorization": f"Basic {auth}"},
                method="GET",
            )
            with urllib.request.urlopen(greq, timeout=15) as gr:
                g = json.loads(gr.read().decode("utf-8"))
            st = str(g.get("status") or "").lower()
            err = g.get("error_code")
            emsg = g.get("error_message")
            if st == "delivered":
                continue
            if err is not None or st in ("failed", "undelivered"):
                detail = f"Twilio SMS {st or 'failed'} (code {err}: {emsg or 'undelivered'})"
                log_check(f"delayed SMS delivery failure for lead {lead_id}: {detail}")
                row = db.execute("SELECT delivered FROM seen WHERE lead_id=?", (lead_id,)).fetchone()
                deliv = [c for c in (json.loads(row[0]) if row else []) if c != "sms"]
                if row:
                    db.execute("UPDATE seen SET delivered=? WHERE lead_id=?", (json.dumps(deliv), lead_id))
                    db.commit()
                if (cfg.get("IMESSAGE_EMAIL_FALLBACK", "on").lower() == "on"
                        and "email_fallback" not in deliv and "email" not in deliv):
                    fb_to = (cfg.get("ALERT_EMAIL_TO") or cfg.get("NOTICE_EMAIL_TO") or "").strip()
                    if fb_to and cfg.get("SMTP_PASSWORD"):
                        logged = parse_alert_log_lead(lead_id)
                        if logged:
                            lead_body = (
                                f"Lead ID: {lead_id}\n"
                                f"Name: {logged.get('name') or '(no name)'}\n"
                                f"Phone: {logged.get('phone') or '(no phone)'}\n"
                                f"Email: {logged.get('email') or '(no email)'}\n"
                                f"Ad: {logged.get('ad') or '(not provided)'}"
                            )
                        else:
                            lead_body = f"Lead ID {lead_id} (see alerts.log on Mac)"
                        try:
                            send("email", dict(cfg, ALERT_EMAIL_TO=fb_to),
                                 "New Smarter Poker lead (delayed SMS fallback)",
                                 f"[Automatic email fallback: carrier rejected SMS after send — {detail}]\n\n{lead_body}")
                            if row:
                                deliv.append("email_fallback")
                                db.execute("UPDATE seen SET delivered=? WHERE lead_id=?", (json.dumps(deliv), lead_id))
                                db.commit()
                        except Exception:
                            pass
                notice_once_a_day(cfg, db, "channel-sms", "LEAD ALERTS ARE NOT GETTING THROUGH",
                                  f"A lead text was later rejected by the carrier ({detail}). "
                                  f"Lead details were sent by email fallback when possible.")
                continue
        except Exception:
            pass
        try:
            if sent_at and datetime.fromisoformat(sent_at) >= cutoff:
                kept[lead_id] = info
        except ValueError:
            pass
    set_state(db, "pending_sms_sids", json.dumps(kept) if kept else None)


def _twilio_account_check(cfg):
    """Returns (ok, detail) checking Twilio credentials and active account status."""
    sid, tok, frm = _twilio_creds(cfg)
    if not (sid and tok and frm):
        return False, "Twilio SMS credentials or phone number missing"
    base = (cfg.get("TWILIO_API_BASE") or "https://api.twilio.com").rstrip("/")
    auth = base64.b64encode(f"{sid}:{tok}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        f"{base}/2010-04-01/Accounts/{sid}.json",
        headers={"Authorization": f"Basic {auth}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            d = json.loads(resp.read().decode("utf-8"))
        st = str(d.get("status") or "").lower()
        if st == "active":
            return True, f"Twilio SMS account is active (from ...{frm[-4:]})"
        return False, f"Twilio SMS account status is '{st or 'unknown'}'"
    except Exception as e:
        return False, f"Twilio SMS check failed ({e.__class__.__name__})"


def send(channel, cfg, title, body):
    """Lead text is passed as arguments, never pasted into a script, so it cannot run as code."""
    if channel == "stdout":
        print(f"--- {title} ---\n{body}\n")
    elif channel == "mac":
        osascript(["on run argv",
                   'display notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"',
                   "end run"], body, title)
    elif channel == "sms":
        to_number = (cfg.get("SMS_TO") or cfg.get("IMESSAGE_TO") or "").strip()
        return _twilio_send(cfg, to_number, body)
    elif channel == "imessage":
        if not cfg["IMESSAGE_TO"]:
            raise RuntimeError("IMESSAGE_TO is not set")
        verify = cfg.get("IMESSAGE_VERIFY", "on").lower() == "on"
        db_path = _messages_db_path(cfg) if verify else None
        can_verify = verify and _messages_db_readable(db_path)
        before = _messages_latest_outgoing(db_path, cfg["IMESSAGE_TO"]) if can_verify else None
        before_rowid = before[0] if before else 0
        _send_messages_service("iMessage", body, cfg["IMESSAGE_TO"])
        if can_verify:
            try:
                wait_s = float(cfg.get("IMESSAGE_VERIFY_WAIT") or 8)
            except ValueError:
                wait_s = 8.0
            ok, reason = _verify_messages_delivery(db_path, cfg["IMESSAGE_TO"], before_rowid, wait_s)
            if not ok:
                # Automatic SMS fallback: prefer Twilio SMS if configured and recipient is phone-shaped.
                sid, tok, frm = _twilio_creds(cfg)
                sms_to = (cfg.get("SMS_TO") or cfg.get("IMESSAGE_TO") or "").strip()
                if sid and tok and frm and sms_to and "@" not in sms_to:
                    return _twilio_send(cfg, sms_to, body)
                sms_ok = False
                try:
                    sms_before = _messages_latest_outgoing(db_path, cfg["IMESSAGE_TO"])
                    sms_rowid = sms_before[0] if sms_before else before_rowid
                    _send_messages_service("SMS", body, cfg["IMESSAGE_TO"])
                    sms_ok, _ = _verify_messages_delivery(db_path, cfg["IMESSAGE_TO"], sms_rowid, wait_s)
                except Exception:
                    sms_ok = False
                if not sms_ok:
                    raise RuntimeError(f"iMessage failed to deliver: {reason}")
    elif channel == "email":
        if not (cfg["ALERT_EMAIL_TO"] and cfg["SMTP_PASSWORD"]):
            raise RuntimeError("email alerts need ALERT_EMAIL_TO and the mailbox password")
        m = EmailMessage()
        m["From"] = formataddr(("Smarter.Poker Lead Watcher", cfg["SMTP_USER"]))
        m["To"] = cfg["ALERT_EMAIL_TO"]
        m["Subject"] = title
        m["Message-ID"] = make_msgid(domain="smarter.poker")
        m.set_content(body)
        smtp_send(cfg, m)
    else:
        raise RuntimeError(f"unknown channel '{channel}'")


def smtp_send(cfg, msg):
    if not msg["Date"]:
        msg["Date"] = formatdate(localtime=True)     # mail with no date is a classic spam signal
    host, port = cfg["SMTP_HOST"], as_int(cfg, "SMTP_PORT")
    if cfg["SMTP_INSECURE_TEST"] == "yes" and host in ("127.0.0.1", "localhost"):
        with smtplib.SMTP(host, port, timeout=30) as s:      # only for the local test stand-in
            s.send_message(msg)
        return
    with smtplib.SMTP_SSL(host, port, timeout=30, context=ssl.create_default_context()) as s:
        s.login(cfg["SMTP_USER"], cfg["SMTP_PASSWORD"])
        s.send_message(msg)


def mail_login(cfg):
    """Returns None when the mailbox accepts the saved password, otherwise the reason in plain words."""
    if not cfg["SMTP_PASSWORD"]:
        return "no mailbox password saved"
    if cfg["SMTP_INSECURE_TEST"] == "yes":
        return None
    try:
        with smtplib.SMTP_SSL(cfg["SMTP_HOST"], as_int(cfg, "SMTP_PORT"), timeout=30,
                              context=ssl.create_default_context()) as s:
            s.login(cfg["SMTP_USER"], cfg["SMTP_PASSWORD"])
        return None
    except smtplib.SMTPAuthenticationError:
        return "the mailbox rejected the password"
    except Exception as e:
        return f"could not reach the mail server ({e.__class__.__name__})"


def channels(cfg):
    return ["file"] + [c.strip() for c in cfg["CHANNELS"].split(",") if c.strip()]


BLOCK_STAMP = re.compile(r" logged (\S+)$")


def write_alert_file(marker, body):
    path = HOME / "alerts.log"
    if path.exists() and marker in path.read_text():
        return
    with open(path, "a") as f:
        f.write(f"{marker} logged {now().isoformat()}\n{body}\n\n")
        f.flush()
        os.fsync(f.fileno())
    os.chmod(path, 0o600)


def purge_alerts(cfg):
    """Delete alert text older than PURGE_DAYS. Returns how many entries were removed."""
    path, days = HOME / "alerts.log", as_int(cfg, "PURGE_DAYS")
    if days <= 0 or not path.exists():
        return 0
    cutoff, kept, removed = now() - timedelta(days=days), [], 0
    for block in [b for b in path.read_text().split("\n\n") if b.strip()]:
        first, _, rest = block.partition("\n")
        m = BLOCK_STAMP.search(first)
        if not m:
            first = f"{first} logged {now().isoformat()}"
        elif datetime.fromisoformat(m.group(1)) < cutoff:
            removed += 1
            continue
        kept.append(first + "\n" + rest)
    tmp = HOME / "alerts.log.tmp"
    tmp.write_text("".join(b + "\n\n" for b in kept))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return removed


def notice(cfg, key, title, body, send_email=True):
    write_alert_file(f"[notice {key}]", f"{title}\n{body}")
    for ch in channels(cfg)[1:]:
        if ch == "email":
            continue
        try:
            send(ch, cfg, title, f"{title}\n{body}" if ch in ("imessage", "sms") else body)
        except Exception:
            pass
    if send_email and cfg["NOTICE_EMAIL_TO"] and cfg["SMTP_PASSWORD"]:     # second route, so a dead text channel is not silent
        try:
            m = EmailMessage()
            m["From"] = formataddr(("Smarter.Poker Lead Watcher", cfg["SMTP_USER"]))
            m["To"] = cfg["NOTICE_EMAIL_TO"]
            m["Subject"] = title
            m["Message-ID"] = make_msgid(domain="smarter.poker")
            m.set_content(body)
            smtp_send(cfg, m)
        except Exception:
            pass


def notice_once_a_day(cfg, db, key, title, body):
    stamp = now().astimezone(CHICAGO).strftime("%Y-%m-%d")
    if get_state(db, f"daily_notice_{key}") != stamp:
        set_state(db, f"daily_notice_{key}", stamp)
        notice(cfg, f"{key} {stamp}", title, body)


# ---------------------------------------------------------------- welcome email

def welcome_blocker(cfg):
    if cfg["WELCOME_EMAIL"].lower() != "on":
        return "switched off"
    if not cfg["SMTP_PASSWORD"]:
        return "no mailbox password saved"
    if not (HOME / cfg["LOGO_FILE"]).is_file():
        return "the logo file is missing from the watcher folder"
    return None


def can_email(lead, is_test):
    email = lead_fields(lead)["email"]
    if is_test or looks_like_test(lead):
        return False
    return bool(EMAIL_SHAPE.fullmatch(email)) and not email.lower().endswith(NEVER_EMAIL_DOMAINS)


def title_case(text):
    """House style for this email: the first letter of every word is a capital."""
    return re.sub(r"(^|[\s(\"'])([a-z])", lambda m: m.group(1) + m.group(2).upper(), text)


def personal_signup_url(cfg, lead, skip_followups=False, prefer_email_url=False, email_urls_out=None):
    """Requests a zero-PII encrypted ?p= signup prefill URL for this lead via World Hub.
    When World Hub returns `emailUrl` (carrying a signed emailProven claim for email-only
    links), caches it in `email_urls_out` (or returns it when `prefer_email_url=True`).
    Always falls back cleanly to cfg['SIGNUP_URL'] on any error or when not configured."""
    api = (cfg.get("PREFILL_LINK_API") or "").strip()
    key = (cfg.get("LEAD_SYNC_KEY") or "").strip()
    if not (api and key):
        return cfg["SIGNUP_URL"], False
    if not api.startswith("https://") and cfg.get("SMTP_INSECURE_TEST") != "yes":
        return cfg["SIGNUP_URL"], False
    f = lead_fields(lead) if "field_data" in lead else {
        "name": (lead.get("full_name") or lead.get("name") or "").strip(),
        "email": (lead.get("email") or "").strip(),
        "phone": (lead.get("phone") or "").strip(),
    }
    if not (f["name"] or f["email"] or f["phone"]):
        return cfg["SIGNUP_URL"], False
    m = re.search(r"/i/([A-HJ-NP-Z2-9]{7})(?:[/?#]|$)", cfg.get("SIGNUP_URL", ""))
    payload = {
        "fullName": f["name"],
        "email": f["email"],
        "phone": f["phone"],
        "inviteCode": m.group(1) if m else "ZG9YGMZ",
    }
    lead_key_id = str(lead.get("id") or lead.get("lead_id") or "").strip()
    if lead_key_id:
        payload["leadgenId"] = lead_key_id
    if lead.get("ad_id"):
        payload["adId"] = str(lead.get("ad_id")).strip()
    if lead.get("adset_id") or lead.get("adgroup_id"):
        payload["adgroupId"] = str(lead.get("adset_id") or lead.get("adgroup_id")).strip()
    if lead.get("form_id"):
        payload["formId"] = str(lead.get("form_id")).strip()
    if lead.get("ad_name"):
        payload["adName"] = str(lead.get("ad_name")).strip()
    if lead.get("form_name"):
        payload["formName"] = str(lead.get("form_name")).strip()
    pids = [p.strip() for p in (cfg.get("PAGE_IDS") or "").split(",") if p.strip()]
    if pids:
        payload["pageId"] = pids[0]
    if skip_followups or (cfg.get("FOLLOWUP_EMAILS") or "off").lower() == "on":
        payload["skipFollowups"] = True
    req = urllib.request.Request(api, data=json.dumps(payload).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("x-lead-key", key)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            res = json.loads(r.read().decode() or "{}")
            url = (res.get("url") or "").strip()
            email_url = (res.get("emailUrl") or "").strip()
            valid_url = url if (url.startswith("https://smarter.poker/i/") and "?p=" in url) else ""
            valid_email_url = email_url if (email_url.startswith("https://smarter.poker/i/") and "?p=" in email_url) else ""
            if valid_email_url and isinstance(email_urls_out, dict) and lead_key_id:
                email_urls_out[lead_key_id] = valid_email_url
            if prefer_email_url and valid_email_url:
                return valid_email_url, True
            if valid_url:
                return valid_url, True
    except Exception:
        pass
    return cfg["SIGNUP_URL"], False


def signup_link_problem(cfg, db=None):
    """Verifies SIGNUP_URL responds HTTP 200 before emailing leads. Cached for 60 minutes."""
    if (cfg.get("SIGNUP_HEALTH_CHECK") or "on").lower() != "on":
        return None
    override = (cfg.get("SIGNUP_HEALTH_URL") or "").strip()
    if cfg.get("SMTP_INSECURE_TEST") == "yes" and not override:
        return None
    target = override or cfg["SIGNUP_URL"]
    if not target.startswith(("https://", "http://")):
        return "signup URL is invalid"
    if db is not None:
        last_ok = get_state(db, "signup_health_last_ok")
        if last_ok and get_state(db, "signup_health_url") == target:
            try:
                if now() - datetime.fromisoformat(last_ok) < timedelta(minutes=60):
                    return None
            except ValueError:
                pass
    req = urllib.request.Request(
        target, method="GET",
        headers={"User-Agent": f"SmarterPoker-LeadWatcher/{VERSION} (health-check bot)"},
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            status = getattr(r, "status", 200)
            if 200 <= status < 400:
                if db is not None:
                    set_state(db, "signup_health_last_ok", now().isoformat())
                    set_state(db, "signup_health_url", target)
                return None
            return f"signup link returned HTTP {status}"
    except urllib.error.HTTPError as e:
        return f"signup link returned HTTP {e.code}"
    except Exception as e:
        return f"could not reach signup link ({e.__class__.__name__})"


def build_welcome(cfg, lead, to=None, signup_url=None):
    f = lead_fields(lead)
    first = title_case(re.sub(r"[^A-Za-z .'\-]", "", f["name"]).split(" ")[0][:30].lower()) or "Player"
    url = (signup_url or cfg["SIGNUP_URL"]).strip()
    addr = cfg.get("POSTAL_ADDRESS", "").strip()
    T = {  # every visible sentence, written in the house style and checked by title_case()
        "subject": "Welcome To Smarter.Poker: Your First Month Of VIP Is $1",
        "hello": f"Welcome To Smarter.Poker, {first}",
        "lead": "Your Seat Is Waiting. Finish Creating Your Account And Step Into The Club.",
        "signup": "Sign Up And Start Playing Today",
        "only": "Only At Smarter.Poker",
        "tag": "New Member Offer",
        "offer": "$1 First Month VIP",
        "button": "Claim My $1 VIP Month",
        "terms": "Then $20 A Month. Cancel Anytime After The First 10 Days Of Activation. The 25 Chips Are For New Players.",
        "help": "Questions? Message Us Directly On Smarter.Poker "
                "Or Just Reply To This Email.",
        "why": "You Are Receiving This Because You Asked For Information Through Our Signup Form. "
               "To Stop Receiving Our Emails, Reply STOP.",
        "sign": "Smarter.Poker Support",
    }
    T = {k: title_case(v) for k, v in T.items()}
    msg = EmailMessage()
    msg["From"] = formataddr(("Smarter.Poker", cfg["SMTP_USER"]))
    msg["To"] = to or f["email"]
    msg["Reply-To"] = cfg["SMTP_USER"]
    msg["Subject"] = T["subject"]
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain="smarter.poker")
    msg["List-Unsubscribe"] = f"<mailto:{cfg['SMTP_USER']}?subject=STOP>"   # gives mail apps a real opt-out button
    msg.set_content(
        f"{T['hello']}\n\n{T['lead']}\n\n{T['signup']}\n{url}\n\n{T['offer']}\n  25 Chips\n  500 Diamonds\n"
        f"  1 Month VIP\n\n{T['button']}: {url}\n{T['terms']}\n\n{T['only']}\n\n{T['help']}\n\n{T['sign']}\n\n"
        f"{T['why']}\n"
        + (f"{addr}\n" if addr else ""))
    F = "font-family:Helvetica,Arial,sans-serif;"

    def perk(big, small):
        return (f'<td width="33%" align="center" valign="top" style="padding:5px;">'
                f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
                f'style="background:#1b222d;background-image:linear-gradient(180deg,#2a3442 0%,#161c25 100%);'
                f'border:1px solid #3b4757;border-top:1px solid #6b7c92;border-radius:12px;table-layout:fixed;">'
                f'<tr><td align="center" height="44" valign="bottom" style="height:44px;padding:8px 2px 0;{F}'
                f'font-size:26px;line-height:30px;font-weight:bold;color:#ffffff;white-space:nowrap;">{big}</td></tr>'
                f'<tr><td align="center" height="34" valign="top" style="height:34px;padding:2px 2px 0;{F}'
                f'font-size:11px;line-height:16px;letter-spacing:1px;color:#7fe3f5;white-space:nowrap;">'
                f'{small}</td></tr></table></td>')

    html = f"""<!doctype html><html><head><meta name="color-scheme" content="dark"></head>
<body style="margin:0;padding:0;background:#06080c;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#06080c;">
<tr><td align="center" style="padding:28px 10px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;
background:#10151c;background-image:linear-gradient(180deg,#1d2530 0%,#0d1117 55%,#0a0d12 100%);
border:1px solid #2f3a48;border-top:1px solid #7d8da3;border-bottom:1px solid #05070a;border-radius:18px;">
<tr><td height="3" style="font-size:0;line-height:0;background:#22c7e6;
background-image:linear-gradient(90deg,#0d1117 0%,#22c7e6 30%,#b6f3ff 50%,#22c7e6 70%,#0d1117 100%);
border-radius:18px 18px 0 0;">&nbsp;</td></tr>
<tr><td align="center" style="padding:26px 30px 2px;">
<img src="cid:smarterpokerlogo" width="170" alt="Smarter.Poker" style="display:block;border:0;outline:none;">
</td></tr>
<tr><td align="center" style="padding:12px 30px 4px;{F}font-size:26px;font-weight:bold;color:#f2f5f9;
letter-spacing:0.3px;">{T['hello']}</td></tr>
<tr><td align="center" style="padding:6px 44px 16px;{F}font-size:15px;line-height:23px;color:#a9b4c3;">
{T['lead']}</td></tr>
<tr><td align="center" style="padding:0 22px 6px;">
<a href="{url}" style="display:inline-block;background:#c9d2de;
background-image:linear-gradient(180deg,#ffffff 0%,#c9d2de 45%,#8793a3 100%);color:#0a0d12;text-decoration:none;
{F}font-size:16px;font-weight:bold;letter-spacing:0.3px;padding:15px 22px;border-radius:30px;
border:1px solid #ffffff;white-space:nowrap;">{T['signup']}</a></td></tr>
<tr><td align="center" style="padding:6px 22px 22px;{F}font-size:13px;line-height:20px;">
<a href="{url}" style="color:#7fe3f5;text-decoration:underline;white-space:nowrap;">{url}</a></td></tr>
<tr><td style="padding:0 22px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0c1016;
background-image:linear-gradient(180deg,#141b25 0%,#0a0e14 100%);border:1px solid #22c7e6;
border-radius:14px;">
<tr><td align="center" style="padding:20px 16px 2px;{F}font-size:12px;letter-spacing:3px;color:#7fe3f5;">
{T['tag']}</td></tr>
<tr><td align="center" style="padding:4px 16px 12px;{F}font-size:30px;font-weight:bold;color:#ffffff;">
{T['offer']}</td></tr>
<tr><td style="padding:0 6px 6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;"><tr>
{perk("25", "Chips")}{perk("500", "Diamonds")}{perk("1", "Month VIP")}
</tr></table></td></tr>
<tr><td align="center" style="padding:16px 16px 8px;">
<a href="{url}" style="display:inline-block;background:#1aa7c4;
background-image:linear-gradient(180deg,#8deeff 0%,#22c7e6 45%,#0f7f99 100%);color:#04121a;text-decoration:none;
{F}font-size:16px;font-weight:bold;letter-spacing:0.3px;padding:15px 26px;border-radius:30px;
border:1px solid #c9f6ff;white-space:nowrap;">{T['button']}</a></td></tr>
<tr><td align="center" style="padding:6px 24px 20px;{F}font-size:12px;line-height:18px;color:#7d8998;">
{T['terms']}</td></tr>
</table></td></tr>
<tr><td align="center" style="padding:24px 30px 0;{F}font-size:18px;font-weight:bold;letter-spacing:2px;
color:#e8edf4;">{T['only']}</td></tr>
<tr><td align="center" style="padding:6px 0 0;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td width="120" height="2" style="font-size:0;line-height:0;background:#22c7e6;
background-image:linear-gradient(90deg,#0d1117 0%,#22c7e6 50%,#0d1117 100%);">&nbsp;</td></tr></table></td></tr>
<tr><td align="center" style="padding:18px 40px 8px;{F}font-size:14px;line-height:22px;color:#a9b4c3;">
{T['help']}</td></tr>
<tr><td align="center" style="padding:16px 36px 26px;border-top:1px solid #1f2733;{F}font-size:11px;
line-height:17px;color:#5f6b7a;">{T['why']}{("<br>" + addr) if addr else ""}</td></tr>
</table></td></tr></table></body></html>"""
    msg.add_alternative(html, subtype="html")
    logo = HOME / cfg["LOGO_FILE"]
    if logo.is_file():
        msg.get_payload()[1].add_related(logo.read_bytes(), "image", "png", cid="<smarterpokerlogo>",
                                         filename="smarter-poker.png", disposition="inline")
    return msg


def validate_welcome(cfg, msg, signup_url=None):
    """Quality gate run on every welcome email right before it is sent. Returns a list of problems."""
    problems = []
    url = (signup_url or cfg["SIGNUP_URL"]).strip()
    addr = cfg.get("POSTAL_ADDRESS", "").strip()
    plain = msg.get_body(("plain",)).get_content()
    hb = msg.get_body(("html",))
    html = hb.get_content() if hb else ""
    visible = re.sub(r"<[^>]+>", " ", html).replace("&nbsp;", " ")

    def lower_words(text):
        text = text.replace(addr, " ") if addr else text
        return [w for w in text.split() if "://" not in w and "@" not in w and w[0].isalpha() and not w[0].isupper()]

    if not url.startswith("https://smarter.poker"):
        problems.append("the signup link is not a https://smarter.poker address")
    if lower_words(msg["Subject"] or "x") or lower_words(plain) or lower_words(visible):
        problems.append("some words do not start with a capital letter")
    if plain.count(url) < 2 or html.count(f'href="{url}"') < 3:
        problems.append("the signup link is missing somewhere")
    if not any(p.get_content_type() == "image/png" for p in msg.walk()) or "cid:smarterpokerlogo" not in html:
        problems.append("the logo is not attached")
    if len(re.findall(r"height:44px", html)) != 3 or len(re.findall(r"height:34px", html)) != 3:
        problems.append("the three offer boxes are not identical")
    for must in ("$1 First Month VIP", "Then $20 A Month. Cancel Anytime After The First 10 Days Of Activation.", "Reply STOP", "Smarter.Poker",
                 "Sign Up And Start Playing Today", "Only At Smarter.Poker"):
        if must not in plain or must not in visible:
            problems.append(f"the line '{must}' is missing")
    if addr and (addr not in plain or addr not in html):
        problems.append("the postal address is missing")
    if not EMAIL_SHAPE.fullmatch(msg["To"] or ""):
        problems.append("the recipient address is not valid")
    if not msg["Date"] or not msg["Message-ID"] or "mailto:" not in (msg["List-Unsubscribe"] or ""):
        problems.append("a required mail header (date, ID or unsubscribe) is missing")
    if "smarter.poker" not in (msg["From"] or "").lower() or "@smarter.poker" not in (msg["Message-ID"] or "").lower():
        problems.append("the sender is not a smarter.poker address")
    if len(msg.as_bytes()) > 400_000:
        problems.append("the email is too large")
    return problems


def send_welcome(cfg, lead, to=None, signup_url=None):
    use_url = signup_url or cfg["SIGNUP_URL"]
    msg = build_welcome(cfg, lead, to, signup_url=use_url)
    problems = validate_welcome(cfg, msg, signup_url=use_url)
    if problems:
        raise WelcomeTemplateError("; ".join(problems))
    smtp_send(cfg, msg)


def build_followup(cfg, lead_row, stage, signup_url=None):
    """Builds a crisp 24h or 72h follow-up email strictly for leads who have not created an account yet."""
    first = title_case(re.sub(r"[^A-Za-z .'\-]", "", lead_row.get("full_name") or "").split(" ")[0][:30].lower()) or "Player"
    url = (signup_url or cfg["SIGNUP_URL"]).strip()
    addr = cfg.get("POSTAL_ADDRESS", "").strip()
    if stage == "72h":
        T = {
            "subject": f"Final Reminder, {first}: Claim Your $1 First Month VIP + 25 Chips",
            "hello": f"Your Seat Is Still Open, {first}",
            "lead": "You Requested Access To Smarter.Poker A Few Days Ago. Finish Setting Up Your Account In One Tap Before This Offer Closes.",
            "button": "Finish My Free Signup",
        }
    else:
        T = {
            "subject": f"Quick Reminder, {first}: Your Seat At Smarter.Poker Is Waiting",
            "hello": f"Ready To Play, {first}?",
            "lead": "We Saved Your Spot From Your Facebook Request. Tap Below To Finish Creating Your Account With Your Details Already Filled In.",
            "button": "Complete My Account",
        }
    T.update({
        "offer": "$1 First Month VIP — 25 Chips, 500 Diamonds, 1 Month VIP",
        "terms": "Then $20 A Month. Cancel Anytime After The First 10 Days Of Activation. The 25 Chips Are For New Players.",
        "help": "Questions? Message Us Directly On Smarter.Poker Or Reply Directly To This Email.",
        "why": "You Are Receiving This Because You Requested Information Through Our Facebook Form And Have Not Finished Signing Up Yet. Reply STOP To Opt Out Anytime.",
        "sign": "Smarter.Poker Support",
    })
    T = {k: title_case(v) for k, v in T.items()}
    msg = EmailMessage()
    msg["From"] = formataddr(("Smarter.Poker", cfg["SMTP_USER"]))
    msg["To"] = lead_row["email"]
    msg["Reply-To"] = cfg["SMTP_USER"]
    msg["Subject"] = T["subject"]
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain="smarter.poker")
    msg["List-Unsubscribe"] = f"<mailto:{cfg['SMTP_USER']}?subject=STOP>"
    msg.set_content(
        f"{T['hello']}\n\n{T['lead']}\n\n{T['button']}: {url}\n\n{T['offer']}\n{T['terms']}\n\n"
        f"{T['help']}\n\n{T['sign']}\n\n{T['why']}\n" + (f"{addr}\n" if addr else "")
    )
    F = "font-family:Helvetica,Arial,sans-serif;"
    html = f"""<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#06080c;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#06080c;">
<tr><td align="center" style="padding:28px 10px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#10151c;border:1px solid #2f3a48;border-radius:16px;">
<tr><td height="3" style="font-size:0;line-height:0;background:#22c7e6;border-radius:16px 16px 0 0;">&nbsp;</td></tr>
<tr><td align="center" style="padding:24px 30px 4px;">
<img src="cid:smarterpokerlogo" width="150" alt="Smarter.Poker" style="display:block;border:0;">
</td></tr>
<tr><td align="center" style="padding:12px 28px 6px;{F}font-size:24px;font-weight:bold;color:#f2f5f9;">{html_escape(T['hello'])}</td></tr>
<tr><td align="center" style="padding:6px 36px 18px;{F}font-size:15px;line-height:23px;color:#a9b4c3;">{html_escape(T['lead'])}</td></tr>
<tr><td align="center" style="padding:0 22px 14px;">
<a href="{html_escape(url)}" style="display:inline-block;background:#22c7e6;color:#04121a;text-decoration:none;{F}font-size:16px;font-weight:bold;padding:14px 28px;border-radius:30px;">{html_escape(T['button'])}</a></td></tr>
<tr><td align="center" style="padding:6px 28px 16px;{F}font-size:13px;color:#7fe3f5;font-weight:bold;">{html_escape(T['offer'])}</td></tr>
<tr><td align="center" style="padding:0 28px 16px;{F}font-size:12px;color:#7d8998;">{html_escape(T['terms'])}</td></tr>
<tr><td align="center" style="padding:12px 32px 12px;{F}font-size:13px;color:#a9b4c3;">{html_escape(T['help'])}</td></tr>
<tr><td align="center" style="padding:14px 32px 24px;border-top:1px solid #1f2733;{F}font-size:11px;line-height:17px;color:#5f6b7a;">{html_escape(T['why'])}{("<br>" + html_escape(addr)) if addr else ""}</td></tr>
</table></td></tr></table></body></html>"""
    msg.add_alternative(html, subtype="html")
    logo = HOME / cfg["LOGO_FILE"]
    if logo.is_file():
        msg.get_payload()[1].add_related(logo.read_bytes(), "image", "png", cid="<smarterpokerlogo>",
                                         filename="smarter-poker.png", disposition="inline")
    return msg


def process_followups(cfg, db):
    """Sends 24h and 72h follow-up emails strictly to leads who have not created an account yet.
    Atomically claims each send via fn_lead_capture_followup_mark BEFORE SMTP send."""
    if cfg.get("FOLLOWUP_EMAILS", "off").lower() != "on":
        return 0
    if welcome_blocker(cfg) or list_blocker(cfg, db):
        return 0
    last = get_state(db, "followup_last_check")
    every = timedelta(minutes=as_int(cfg, "FOLLOWUP_CHECK_MINUTES"))
    if last and now() - datetime.fromisoformat(last) < every:
        return 0
    set_state(db, "followup_last_check", now().isoformat())
    link_err = signup_link_problem(cfg, db)
    if link_err:
        notice_once_a_day(cfg, db, "signup-link-broken", "SIGNUP LINK IS BROKEN",
                          f"Welcome and follow-up emails are paused because {cfg['SIGNUP_URL']} failed its health check: {link_err}.")
        return 0
    try:
        due = db_rpc(cfg, "fn_lead_capture_followup_due", {})
    except ListSyncError:
        return 0
    if not isinstance(due, list):
        return 0
    sent = 0
    for row in due:
        lead_id = str(row.get("lead_id") or "")
        stage = str(row.get("stage") or "")
        to_email = (row.get("email") or "").strip()
        if not (lead_id and stage in ("24h", "72h") and EMAIL_SHAPE.fullmatch(to_email)):
            continue
        if to_email.lower().endswith(NEVER_EMAIL_DOMAINS):
            continue
        try:
            claim = db_rpc(cfg, "fn_lead_capture_followup_mark", {"p_lead_id": lead_id, "p_stage": stage})
        except ListSyncError:
            break
        if claim != "marked":
            continue
        use_url, _ = personal_signup_url(cfg, row, prefer_email_url=True)
        try:
            msg = build_followup(cfg, row, stage, signup_url=use_url)
            smtp_send(cfg, msg)
            sent += 1
            log_check(f"follow-up email ({stage}) sent for lead {lead_id}")
        except MAIL_SYSTEM_ERRORS as e:
            log_check(f"follow-up email ({stage}) for {lead_id} failed: {e.__class__.__name__}")
            break
        except Exception as e:
            log_check(f"follow-up email ({stage}) for {lead_id} failed: {e.__class__.__name__}")
    return sent


def test_email_request(cfg, db):
    """If the file send_test_email holds an address, send the welcome email there once."""
    path = HOME / "send_test_email"
    if not path.exists():
        return
    to = path.read_text().strip()
    if not EMAIL_SHAPE.fullmatch(to):
        path.unlink()
        log_check("test email NOT sent: the address in send_test_email is not a valid email address")
        return
    if not cfg["SMTP_PASSWORD"]:
        if get_state(db, "test_email_waiting") != "1":
            set_state(db, "test_email_waiting", "1")
            log_check("test email is waiting: no mailbox password saved yet (run install.sh)")
            notice(cfg, now().strftime("testmail-wait %Y-%m-%d %H:%M"), "Test welcome email is waiting",
                   f"It will go to {to} as soon as the Support@Smarter.Poker mailbox password is saved. "
                   f"Run: bash ~/.smarter-poker/lead-watcher/install.sh")
        return
    path.unlink()
    set_state(db, "test_email_waiting", None)
    sample = {"field_data": [{"name": "full_name", "values": ["Daniel"]}, {"name": "email", "values": [to]}]}
    try:
        send_welcome(cfg, sample, to)
        log_check(f"test welcome email sent to {to}")
        notice(cfg, now().strftime("testmail %Y-%m-%d %H:%M:%S"), "Test welcome email sent",
               f"Sent to {to} from {cfg['SMTP_USER']}. Check the inbox (and the spam folder).")
    except Exception as e:
        why = f"{e.__class__.__name__}: {str(e)[:160]}"
        log_check(f"test welcome email to {to} FAILED: {why}")
        notice(cfg, now().strftime("testmail-fail %Y-%m-%d %H:%M:%S"), "Test welcome email FAILED",
               f"Could not send to {to}. Reason: {why}. A wrong mailbox password is the usual cause.")


# ---------------------------------------------------------------- marketing list

class ListSyncError(Exception):
    """The database refused or could not be reached. config=True means a setting is wrong, not a blip."""
    def __init__(self, text, config=False):
        super().__init__(text)
        self.config = config


def list_blocker(cfg, db=None):
    """None when leads may be sent to the marketing list. LIST_SYNC=auto waits quietly until the
    marketing list answers once (checked every 15 minutes), then behaves exactly like on."""
    mode = cfg["LIST_SYNC"].lower()
    if mode not in ("on", "auto"):
        return "switched off"
    missing = [k for k in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "LEAD_SYNC_KEY") if not cfg[k]]
    if missing:
        return "not set up yet (missing " + ", ".join(missing) + ")"
    if not cfg["SUPABASE_URL"].startswith("https://") and cfg["SMTP_INSECURE_TEST"] != "yes":
        return "the database address must start with https://"
    if mode == "auto" and db is not None and not list_live(cfg, db):
        return "waiting for the marketing list to come online (checked every 15 minutes)"
    return None


def list_live(cfg, db):
    """LIST_SYNC=auto: true once the marketing list has answered this watcher; remembered for good."""
    if get_state(db, "list_sync_live"):
        return True
    last = get_state(db, "list_live_last_try")
    if last and now() - datetime.fromisoformat(last) < timedelta(minutes=15):
        return False
    set_state(db, "list_live_last_try", now().isoformat())
    try:
        st = db_rpc(cfg, "fn_lead_capture_stats", {})
    except ListSyncError:
        return False
    if not isinstance(st, dict) or "leads" not in st:
        return False
    set_state(db, "list_sync_live", now().isoformat())
    set_state(db, "last_db_heartbeat", now().isoformat())
    log_check("marketing list is online: adding leads and processing STOP replies from now on")
    return True


ACTIONS = {
    "fn_lead_capture_upsert": "upsert",
    "fn_lead_capture_unsubscribe": "unsubscribe",
    "fn_lead_capture_stats": "stats",
    "fn_lead_capture_welcome_claim": "welcome_claim",
    "fn_lead_capture_welcome_unclaim": "welcome_unclaim",
    "fn_lead_capture_bounce": "bounce",
    "fn_lead_capture_day_status": "day_status",
    "fn_lead_capture_followup_due": "followup_due",
    "fn_lead_capture_followup_mark": "followup_mark",
    "fn_lead_capture_record_reply": "record_reply",
}


def db_rpc(cfg, fn, args):
    """Calls the lead-capture Edge Function, the only door to the three database functions.
    The key travels in a header; the database checks its fingerprint."""
    if fn not in ACTIONS:
        raise ListSyncError(f"refused: {fn} is not a lead-capture function", config=True)
    body = {"action": ACTIONS[fn]}
    body.update({k[2:]: v for k, v in args.items() if k.startswith("p_")})
    url = cfg["SUPABASE_URL"].rstrip("/") + "/functions/v1/lead-capture"
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("x-lead-key", cfg["LEAD_SYNC_KEY"])
    if cfg["SUPABASE_PUBLISHABLE_KEY"]:
        req.add_header("apikey", cfg["SUPABASE_PUBLISHABLE_KEY"])
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode() or "{}").get("result")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode()).get("error") or f"HTTP {e.code}"
        except Exception:
            msg = f"HTTP {e.code}"
        raise ListSyncError(f"database said: {msg}", config=e.code in (400, 401, 403, 404, 405, 413))
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise ListSyncError(f"could not reach the database ({e.__class__.__name__})")


LIST_DONE = ("added", "already_on_list", "unsubscribed", "no_email")


def sync_contacts(cfg, db, token, by_id, failed):
    """Adds every real lead to the marketing list once. Safe to repeat: the database ignores repeats
    and never re-subscribes anyone who opted out. Returns how many were newly added."""
    if list_blocker(cfg, db):
        return 0
    rows = db.execute("SELECT lead_id, submitted_at, ad_name, list_attempts FROM seen WHERE is_test=0 "
                      "AND list_status IS NULL AND status IN ('alerted','awaiting_account','baseline') ORDER BY submitted_at "
                      "LIMIT 50").fetchall()
    added = 0
    for lead_id, submitted, ad_name, tries in rows:
        try:
            lead = by_id.get(lead_id) or graph_get(f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
        except RateLimitError:
            raise
        except (AccessError, TransientError) as e:
            db.execute("UPDATE seen SET list_attempts=list_attempts+1, list_status=? WHERE lead_id=?",
                       ("failed (Meta no longer returns this lead)" if tries >= 20 else None, lead_id))
            db.commit()
            failed.append(f"{lead_id}: could not re-read lead for the marketing list ({e})")
            continue
        f = lead_fields(lead)
        try:
            status = db_rpc(cfg, "fn_lead_capture_upsert", {
                "p_lead_id": lead_id, "p_email": f["email"], "p_full_name": f["name"], "p_phone": f["phone"],
                "p_ad_name": lead.get("ad_name") or ad_name or None,
                "p_submitted_at": lead.get("created_time") or submitted,
                "p_ad_id": lead.get("ad_id") or None,
                "p_form_id": lead.get("form_id") or None,
                "p_phone_sha256": _phone_sha256(f["phone"]),
            })
        except ListSyncError as e:
            failed.append(f"{lead_id}: marketing list sync failed ({e})")
            notice_once_a_day(cfg, db, "list-sync", "LEADS ARE NOT REACHING THE MARKETING LIST",
                              f"New leads could not be added to the Smarter.Poker email list: {e}. They are kept "
                              f"on the Mac and will be added automatically once this works. Lead alerts and "
                              f"welcome emails are not affected.")
            break
        if status not in LIST_DONE:
            failed.append(f"{lead_id}: marketing list gave an unexpected answer")
            break
        db.execute("UPDATE seen SET list_status=?, list_attempts=list_attempts+1 WHERE lead_id=?", (status, lead_id))
        db.commit()
        added += status == "added"
    else:
        set_state(db, "daily_notice_list-sync", None)
    return added


STOP_START = re.compile(r"^\W*(stop|unsubscribe|cancel)\b", re.I)
STOP_ANYWHERE = re.compile(r"\b(unsubscribe|remove me|opt[ -]?out|stop (emailing|sending|contacting|messaging)|"
                           r"take me off|no more emails?|don'?t email me|do not email me)\b", re.I)


def is_stop(text):
    return bool(STOP_START.match(text) or STOP_ANYWHERE.search(text))


def _part_text(part):
    if part is None:
        return ""
    if hasattr(part, "get_content"):
        try:
            return part.get_content() or ""
        except Exception:
            pass
    try:
        raw = part.get_payload(decode=True)
        if isinstance(raw, bytes):
            return raw.decode("utf-8", "replace")
        return str(raw or "")
    except Exception:
        return ""


def wants_stop(msg):
    """True when a reply is clearly an opt-out: the subject, or the first few typed lines
    (plain text or HTML-only fallback) before any quoted reply header."""
    subject = re.sub(r"^\s*((re|fwd?)\s*:\s*)+", "", msg["Subject"] or "", flags=re.I)
    if is_stop(subject):
        return True
    part = msg.get_body(("plain",)) if (msg.is_multipart() and hasattr(msg, "get_body")) else msg
    ctype = (part.get_content_type() or "").lower() if part is not None else ""
    text = _part_text(part) if ctype != "text/html" else ""
    if not text.strip():
        html_part = (msg.get_body(("html",)) if (msg.is_multipart() and hasattr(msg, "get_body"))
                     else (part if ctype == "text/html" else None))
        if html_part is not None:
            raw_html = _part_text(html_part)
            text = re.sub(r"<(br|p|div|/p|/div|li)[^>]*>", "\n", raw_html, flags=re.I)
            text = re.sub(r"<[^>]+>", " ", text)
    checked = 0
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(">"):
            continue
        if re.match(r"^(on .+ wrote:|from:|sent:|subject:|_{3,}|-{3,})", line, re.I):
            break
        if is_stop(line):
            return True
        checked += 1
        if checked >= 5:
            break
    return False


BOUNCE_SENDERS = ("mailer-daemon@", "postmaster@", "mail-daemon@", "bounce@", "bounces@")
BOUNCE_SUBJECT = re.compile(
    r"(delivery status notification|undelivered mail|mail delivery fail|returned mail|"
    r"failure notice|undeliverable|address not found|user unknown)", re.I)
BOUNCE_TRANSIENT = re.compile(
    r"(action\s*:\s*(delayed|relayed|expanded)|status\s*:\s*4\.\d+\.\d+|"
    r"delivery\s+(?:is\s+)?delayed|temporary\s+(?:failure|error|problem)|will\s+keep\s+trying)", re.I)
BOUNCE_PERMANENT = re.compile(
    r"(action\s*:\s*failed|status\s*:\s*5\.\d+\.\d+|\b5[0-5]\d\b|"
    r"permanent(?:ly)?\s+fail|address\s+not\s+found|user\s+unknown|no\s+such\s+user|"
    r"mailbox\s+unavailable|does\s+not\s+exist|undeliverable|recipient\s+address\s+rejected)", re.I)
BOUNCE_RCPT_PATTERNS = (
    re.compile(r"(?:Final-Recipient|Original-Recipient)\s*:\s*rfc822\s*;\s*([^\s<>\"']+)", re.I),
    re.compile(r"(?:was not delivered to|could not be delivered to|failed permanently:?|recipient address rejected:?)\s*<?([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24})>?", re.I),
    re.compile(r"<([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24})>\s*:\s*(?:5\d\d|user unknown|no such user|mailbox unavailable)", re.I),
)


def _msg_plain_text(msg):
    parts = []
    if msg.is_multipart():
        for p in msg.walk():
            if p.get_content_type() in ("text/plain", "message/delivery-status"):
                try:
                    parts.append(p.get_content() if hasattr(p, "get_content") else p.get_payload(decode=True).decode(errors="replace"))
                except Exception:
                    pass
    else:
        try:
            parts.append(msg.get_content())
        except Exception:
            pass
    return "\n".join(str(x) for x in parts if x)


def extract_bounced_email(msg, sender):
    """Detects a permanent hard-bounce DSN in Support@Smarter.Poker and extracts the bounced address.
    Ignores temporary 4xx delivery delay notices so valid leads are never permanently suppressed."""
    subj = msg["Subject"] or ""
    is_dsn = (
        any(sender.startswith(p) for p in BOUNCE_SENDERS)
        or bool(BOUNCE_SUBJECT.search(subj))
        or (msg.get_content_type() == "multipart/report")
    )
    if not is_dsn:
        return None
    text = _msg_plain_text(msg)
    combined = f"{subj}\n{text}"
    if BOUNCE_TRANSIENT.search(combined) and not BOUNCE_PERMANENT.search(combined):
        return None
    for pat in BOUNCE_RCPT_PATTERNS:
        for m in pat.finditer(text):
            cand = m.group(1).strip().strip("<>.,;'\"").lower()
            if EMAIL_SHAPE.fullmatch(cand) and not cand.endswith("@smarter.poker"):
                return cand
    return None


def _reply_snippet(msg):
    part = msg.get_body(("plain",)) if msg.is_multipart() else msg
    try:
        text = part.get_content() if part else ""
    except Exception:
        text = ""
    kept = []
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith(">") or s.lower().startswith(("on ", "from:", "sent:", "to:", "subject:")):
            continue
        kept.append(s)
        if len(kept) >= 2:
            break
    return " ".join(kept)[:240]


def process_stop_replies(cfg, db):
    """Reads the Support mailbox WITHOUT changing it (read-only, messages stay unread):
      1. Unsubscribes anyone who replied STOP / unsubscribe.
      2. Suppresses hard-bounced addresses from the marketing list.
      3. Texts the owner immediately when a known lead sends a real human reply.
    Returns count of STOP unsubscribes."""
    if list_blocker(cfg, db) or not cfg["SMTP_PASSWORD"]:
        return 0
    last = get_state(db, "stop_last_check")
    every = timedelta(minutes=as_int(cfg, "STOP_CHECK_MINUTES"))
    if last and now() - datetime.fromisoformat(last) < every:
        return 0
    set_state(db, "stop_last_check", now().isoformat())
    host, port = cfg["IMAP_HOST"], as_int(cfg, "IMAP_PORT")
    box = None
    try:
        if cfg["SMTP_INSECURE_TEST"] == "yes" and host in ("127.0.0.1", "localhost"):
            box = imaplib.IMAP4(host, port)
        else:
            box = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=30)
        box.login(cfg["SMTP_USER"], cfg["SMTP_PASSWORD"])
        typ, data = box.select("INBOX", readonly=True)
        if typ != "OK":
            raise imaplib.IMAP4.error(f"INBOX select failed ({typ})")
        validity = (box.untagged_responses.get("UIDVALIDITY") or [b"0"])[0].decode()
        if get_state(db, "stop_uidvalidity") != validity:
            set_state(db, "stop_uidvalidity", validity)
            set_state(db, "stop_last_uid", 0)
        since = (now() - timedelta(days=14)).strftime("%d-%b-%Y")
        typ, data = box.uid("SEARCH", None, "SINCE", since)
        if typ != "OK":
            raise imaplib.IMAP4.error(f"UID SEARCH failed ({typ})")
        last_uid = int(get_state(db, "stop_last_uid", "0"))
        uids = sorted(int(u) for u in (data[0] or b"").split() if u.isdigit() and int(u) > last_uid)
        done, bounced, replies = 0, 0, 0
        for uid in uids[:200]:
            typ, parts = box.uid("FETCH", str(uid), "(BODY.PEEK[]<0.65536>)")
            if typ != "OK" or not parts:
                continue
            raw = next((p[1] for p in parts if isinstance(p, tuple)), b"")
            msg = email_lib.message_from_bytes(raw, policy=email.policy.default)
            sender = parseaddr(msg["From"] or "")[1].lower()
            bounced_addr = extract_bounced_email(msg, sender)
            if bounced_addr:
                res = db_rpc(cfg, "fn_lead_capture_bounce", {"p_email": bounced_addr})
                if res == "suppressed":
                    bounced += 1
                    log_check(f"suppressed bounced email {_mask_email(bounced_addr)}")
            elif sender and not sender.endswith("@smarter.poker"):
                if wants_stop(msg):
                    result = db_rpc(cfg, "fn_lead_capture_unsubscribe", {"p_email": sender})
                    if result == "unsubscribed":
                        done += 1
                        log_check(f"unsubscribed {_mask_email(sender)} (replied STOP)")
                elif (
                    cfg.get("REPLY_ALERTS", "on").lower() == "on"
                    and not any(sender.startswith(p) for p in BOUNCE_SENDERS)
                    and not (msg["Auto-Submitted"] or "").lower().startswith("auto-")
                ):
                    fp = fingerprint(db, sender)
                    known = db.execute(
                        "SELECT lead_id FROM seen WHERE email_fp=? AND is_test=0 LIMIT 1", (fp,)
                    ).fetchone() if fp else None
                    if known:
                        try:
                            db_rpc(cfg, "fn_lead_capture_record_reply", {"p_email": sender})
                        except ListSyncError:
                            pass
                        snippet = _reply_snippet(msg) or "(no plain-text body)"
                        subj = (msg["Subject"] or "(no subject)").strip()[:120]
                        notice(
                            cfg,
                            f"lead-reply {uid}",
                            "LEAD REPLIED TO EMAIL",
                            f"From: {sender}\nSubject: {subj}\nMessage: {snippet}\nLead ID {known[0]}",
                            send_email=False,
                        )
                        replies += 1
                        log_check(f"hot lead reply alerted for lead {known[0]} (uid {uid})")
            set_state(db, "stop_last_uid", uid)
        set_state(db, "daily_notice_stop-replies", None)
        if bounced:
            log_check(f"bounces suppressed this pass: {bounced}")
        if replies:
            log_check(f"lead replies alerted this pass: {replies}")
        return done
    except (imaplib.IMAP4.error, OSError, ssl.SSLError, ListSyncError, ValueError) as e:
        why = f"{e.__class__.__name__}: {str(e)[:120]}"
        log_check(f"STOP replies could not be checked: {why}")
        notice_once_a_day(cfg, db, "stop-replies", "STOP REPLIES ARE NOT BEING PROCESSED",
                          f"The watcher could not read the Support@Smarter.Poker inbox to find people asking to "
                          f"be removed ({why}). Until fixed, check the inbox by hand for STOP replies.")
        return 0
    finally:
        if box is not None:
            try:
                box.logout()
            except Exception:
                pass


# ---------------------------------------------------------------- seen list

SEEN_COLUMNS = {"ad_name": "TEXT", "ad_id": "TEXT", "is_test": "INTEGER DEFAULT 0", "email_fp": "TEXT", "dup_of": "TEXT",
                "list_status": "TEXT", "list_attempts": "INTEGER DEFAULT 0",
                "welcome_status": "TEXT", "welcome_attempts": "INTEGER DEFAULT 0",
                "bridge_sms_status": "TEXT", "bridge_followup_status": "TEXT"}


def _connect():
    db = sqlite3.connect(HOME / "seen.db", timeout=30)
    if db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise sqlite3.DatabaseError("seen list failed its integrity check")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""CREATE TABLE IF NOT EXISTS seen(
        lead_id TEXT PRIMARY KEY, submitted_at TEXT, first_seen_at TEXT,
        status TEXT, delivered TEXT DEFAULT '[]', attempts INTEGER DEFAULT 0, alerted_at TEXT)""")
    db.execute("CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT)")
    have = {r[1] for r in db.execute("PRAGMA table_info(seen)")}
    for col, kind in SEEN_COLUMNS.items():
        if col not in have:
            db.execute(f"ALTER TABLE seen ADD COLUMN {col} {kind}")
    db.commit()
    return db


def open_db():
    """Opens the seen list. If it is damaged or has vanished after first use, recovers safely:
    restore the newest good backup, or start clean WITHOUT re-alerting or re-emailing anyone."""
    path, marker = HOME / "seen.db", HOME / ".initialized"
    lost = marker.exists() and not path.exists()
    try:
        if lost:
            raise sqlite3.DatabaseError("seen list is missing")
        return _connect()
    except sqlite3.DatabaseError as e:
        stamp = now().strftime("%Y%m%d-%H%M%S")
        for f in (path, HOME / "seen.db-wal", HOME / "seen.db-shm"):
            if f.exists():
                f.rename(f.with_name(f"{f.name}.damaged-{stamp}"))
        restored = None
        for cand in sorted((HOME / "backups").glob("seen-*.db"), reverse=True):
            try:
                c = sqlite3.connect(cand)
                good = c.execute("PRAGMA quick_check").fetchone()[0] == "ok"
                c.close()
            except sqlite3.DatabaseError:
                good = False
            if good:
                shutil.copy(cand, path)
                restored = cand.name
                break
        db = _connect()
        set_state(db, "recovery", "restored" if restored else "baseline")
        set_state(db, "recovery_detail", f"{e}; " + (f"restored {restored}" if restored else "no usable backup"))
        log_check(f"SEEN LIST RECOVERY: {e}; " + (f"restored backup {restored}" if restored
                                                   else "no usable backup, starting clean in no-alert mode"))
        return db


def fingerprint(db, email):
    """A scrambled, one-way fingerprint of an email, so repeats can be spotted without storing the email."""
    import hashlib
    import secrets
    if not email:
        return None
    salt = get_state(db, "fp_salt")
    if not salt:
        salt = secrets.token_hex(16)
        set_state(db, "fp_salt", salt)
    return hashlib.sha256((salt + email.strip().lower()).encode()).hexdigest()[:32]


def get_state(db, key, default=None):
    row = db.execute("SELECT value FROM state WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def set_state(db, key, value):
    if value is None:
        db.execute("DELETE FROM state WHERE key=?", (key,))
    else:
        db.execute("INSERT INTO state(key,value) VALUES(?,?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, str(value)))
    db.commit()


# ---------------------------------------------------------------- checks

def handle_failure(cfg, db, reason, access):
    fails = int(get_state(db, "consecutive_failures", "0")) + 1
    set_state(db, "consecutive_failures", fails)
    blind = access or fails >= BLIND_AFTER_FAILURES
    if blind and not get_state(db, "blind_since"):
        set_state(db, "blind_since", now().isoformat())
    last = get_state(db, "last_blind_alert")
    due = not last or now() - datetime.fromisoformat(last) >= timedelta(hours=BLIND_REPEAT_HOURS)
    alerted = False
    if blind and due:
        set_state(db, "last_blind_alert", now().isoformat())
        notice(cfg, now().strftime("blind %Y-%m-%d %H:%M"), "LEAD WATCHER IS BLIND",
               f"It cannot read leads right now, so new leads will NOT alert until this is fixed.\n"
               f"Reason: {reason}\n"
               f"Blind since: {chicago(datetime.fromisoformat(get_state(db, 'blind_since')))}\n"
               f"It keeps retrying on schedule and will tell you when it can see again.")
        alerted = True
    log_check(f"BLOCKED: {reason} | failed checks in a row {fails}"
              + (" | blind alert sent" if alerted else " | blind alert already sent today" if blind else ""))
    # STOP replies arrive in the mailbox, not at Meta: people asking to be removed must not wait for Meta.
    stopped = process_stop_replies(cfg, db)
    if stopped:
        log_check(f"unsubscribed by STOP reply {stopped} (while Meta is blocked)")


def _append_capped_ids(existing_json, new_ids, cap=500):
    try:
        arr = json.loads(existing_json or "[]")
        if not isinstance(arr, list):
            arr = []
    except ValueError:
        arr = []
    seen = set(arr)
    for lid in new_ids:
        s = str(lid)
        if s not in seen:
            arr.append(s)
            seen.add(s)
    return arr[-cap:]


def _mark_conv_notified(db, lead_id, signed_up=False, is_vip=False):
    """Record a lead as already notified for signup/VIP (insertion-ordered cap, never lexicographic)."""
    lid = str(lead_id)
    if signed_up:
        arr = _append_capped_ids(get_state(db, "conv_notified_signups"), [lid])
        set_state(db, "conv_notified_signups", json.dumps(arr))
    if is_vip:
        arr = _append_capped_ids(get_state(db, "conv_notified_vips"), [lid])
        set_state(db, "conv_notified_vips", json.dumps(arr))


def _lookup_lead_account_status(cfg, db, lead_id, lead=None, mark_notified=True, meta_out=None):
    """Best-effort instant check for whether a newly arrived lead already has a Smarter.Poker account or VIP.
    Upserts the lead into Supabase first (if not yet synced) so fn_lead_capture_day_status can match
    brand-new leads against existing Smarter.Poker profiles immediately on the first SMS.
    Returns (status_text, added_to_list_int)."""
    if list_blocker(cfg, db):
        return "", 0
    added = 0
    try:
        if lead is not None:
            row = db.execute("SELECT list_status, submitted_at, ad_name FROM seen WHERE lead_id=?", (str(lead_id),)).fetchone()
            if row and row[0] is None:
                f = lead_fields(lead)
                st_up = db_rpc(cfg, "fn_lead_capture_upsert", {
                    "p_lead_id": str(lead_id), "p_email": f["email"], "p_full_name": f["name"],
                    "p_phone": f["phone"], "p_ad_name": lead.get("ad_name") or row[2] or None,
                    "p_submitted_at": lead.get("created_time") or row[1],
                    "p_ad_id": lead.get("ad_id") or None,
                    "p_form_id": lead.get("form_id") or None,
                    "p_phone_sha256": _phone_sha256(f["phone"]),
                })
                if st_up in LIST_DONE:
                    db.execute("UPDATE seen SET list_status=?, list_attempts=list_attempts+1 WHERE lead_id=?",
                               (st_up, str(lead_id)))
                    db.commit()
                    added = int(st_up == "added")
        res = db_rpc(cfg, "fn_lead_capture_day_status", {"p_lead_ids": [str(lead_id)]})
        st = res.get(str(lead_id)) if isinstance(res, dict) else None
        if not isinstance(st, dict):
            return "", added
        if isinstance(meta_out, dict):
            meta_out["signed_up_at"] = st.get("signed_up_at")
            meta_out["is_vip"] = bool(st.get("is_vip"))
            meta_out["username"] = (st.get("username") or "").strip()
        uname = (st.get("username") or "").strip()
        if st.get("is_vip"):
            if mark_notified:
                _mark_conv_notified(db, lead_id, signed_up=True, is_vip=True)
            tier = f" ({st['vip_tier']})" if st.get("vip_tier") else ""
            return f"ALREADY VIP{tier}" + (f" (@{uname})" if uname else ""), added
        if st.get("signed_up"):
            if mark_notified:
                _mark_conv_notified(db, lead_id, signed_up=True, is_vip=False)
            return "ALREADY SIGNED UP" + (f" (@{uname})" if uname else ""), added
    except Exception:
        pass
    return "", added


def _is_preexisting_account(lead, acct_meta=None, dup_of=None):
    """Returns True when a lead matched an EXISTING Smarter.Poker account rather than creating a brand-new one.
    Prevents texting the owner 'NEW KINGS CLUB ACCOUNT CREATED!' for existing players who re-submit an ad form."""
    if dup_of and dup_of != "recovery":
        return True
    meta = acct_meta if isinstance(acct_meta, dict) else {}
    signed_ts = _parse_iso_utc(meta.get("signed_up_at"))
    lead_ts = _parse_iso_utc((lead or {}).get("created_time"))
    if signed_ts is not None and lead_ts is not None:
        if (lead_ts - signed_ts).total_seconds() > 300:
            return True
    raw = {(x.get("name") or "").lower(): ", ".join(str(v) for v in (x.get("values") or [])).strip().lower().replace("_", " ")
           for x in ((lead or {}).get("field_data") or [])}
    has_acct = raw.get("do_you_already_have_a_smarter.poker_account?", "")
    if has_acct and (has_acct.startswith("yes") or "already" in has_acct):
        return True
    return False


def _normalize_us_player_phone(raw):
    """Return E.164 +1XXXXXXXXXX strictly for valid 10-digit US/CA phone numbers; empty string otherwise."""
    text = str(raw or "").strip()
    if not text:
        return ""
    if text.startswith("+") and not text.startswith("+1"):
        return ""
    digits = re.sub(r"\D+", "", text)
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) != 10:
        return ""
    if digits[0] in ("0", "1") or digits[3] in ("0", "1"):
        return ""
    if len(set(digits[-7:])) == 1:
        return ""
    return f"+1{digits}"


def _is_player_sms_quiet_hours(current_time=None):
    """True outside 9:00 AM - 8:00 PM America/Chicago (used for delayed 2h follow-up SMS)."""
    dt = (current_time or now()).astimezone(CHICAGO)
    return dt.hour < 9 or dt.hour >= 20


def _build_player_bridge_sms(lead, signup_url, followup=False):
    """Friendly, compliant 1-tap personal signup bridge SMS carrying zero PII in URL (?p= sealed)."""
    f = lead_fields(lead)
    first = re.sub(r"[^A-Za-z'\-]", "", (f["name"] or "").split(" ")[0][:24]).strip()
    first = (first[0].upper() + first[1:].lower()) if first else "there"
    ad_low = str(lead.get("ad_name") or "").lower()
    offer_txt = (
        "Free 35K Tournament Ticket"
        if ("ticket" in ad_low or "35k" in ad_low or "offer=ticket35" in signup_url)
        else "25 Free Chips"
    )
    if followup:
        return (
            f"Hey {first}, quick reminder from Daniel at Smarter.Poker - your Kings Club seat "
            f"& {offer_txt} are still waiting. Your Facebook info is already saved so finishing takes 30s: "
            f"{signup_url} (Reply STOP to opt out)"
        )
    return (
        f"Hi {first}, it's Daniel from Smarter.Poker (Kings Club). Your Facebook info is already filled in - "
        f"tap your personal link to finish creating your free account & claim your {offer_txt}: "
        f"{signup_url} (Reply STOP to opt out)"
    )


def process_player_bridge_sms(cfg, db, token, by_id, minted_urls=None):
    """Automatically texts unconverted US Facebook Lead Form leads their personal 1-tap prefilled
    Smarter.Poker signup link after PLAYER_BRIDGE_SMS_DELAY_SECONDS (default 60s), skipping anyone
    who already finished creating an account. Atomic 'sending' lock prevents any double-text."""
    if (cfg.get("PLAYER_BRIDGE_SMS") or "off").lower() != "on":
        return 0
    sid, tok, frm = _twilio_creds(cfg)
    if not (sid and tok and frm):
        return 0
    delay_s = max(0, as_int(cfg, "PLAYER_BRIDGE_SMS_DELAY_SECONDS"))
    current_time = now()
    minted_urls = minted_urls or {}
    sent = 0

    rows = db.execute(
        "SELECT lead_id, submitted_at, first_seen_at, dup_of, ad_name, email_fp FROM seen "
        "WHERE is_test=0 AND status IN ('awaiting_account','alerted','pending') "
        "AND bridge_sms_status IS NULL ORDER BY submitted_at ASC LIMIT 25"
    ).fetchall()
    for lead_id, submitted_at, first_seen_at, dup_of, ad_name, email_fp in rows:
        if dup_of:
            # Only skip duplicate leads if this person ALREADY received a bridge SMS on an earlier lead.
            # If their prior lead was days ago (before PLAYER_BRIDGE_SMS existed) and they still have no
            # Smarter.Poker account, let them receive one fresh 1-tap prefilled bridge SMS now.
            already_bridged = False
            if email_fp:
                already_bridged = db.execute(
                    "SELECT 1 FROM seen WHERE email_fp=? AND lead_id!=? AND bridge_sms_status LIKE 'sent %' LIMIT 1",
                    (email_fp, lead_id),
                ).fetchone() is not None
            if not already_bridged and dup_of != "recovery":
                already_bridged = db.execute(
                    "SELECT 1 FROM seen WHERE lead_id=? AND bridge_sms_status LIKE 'sent %' LIMIT 1",
                    (dup_of,),
                ).fetchone() is not None
            if already_bridged or dup_of == "recovery":
                db.execute("UPDATE seen SET bridge_sms_status='skipped (duplicate lead)' WHERE lead_id=?", (lead_id,))
                db.commit()
                continue
        sub_dt = _parse_iso_utc(submitted_at)
        if sub_dt and (current_time - sub_dt) > timedelta(hours=2):
            db.execute("UPDATE seen SET bridge_sms_status='skipped (older than 2h)' WHERE lead_id=?", (lead_id,))
            db.commit()
            continue
        ref_dt = _parse_iso_utc(first_seen_at) or sub_dt
        if delay_s > 0 and ref_dt and (current_time - ref_dt).total_seconds() < delay_s:
            continue
        try:
            lead = by_id.get(lead_id) or graph_get(f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
        except RateLimitError:
            raise
        except (AccessError, TransientError):
            continue
        if looks_like_test(lead):
            db.execute("UPDATE seen SET bridge_sms_status='skipped (test lead)' WHERE lead_id=?", (lead_id,))
            db.commit()
            continue
        acct_status, _ = _lookup_lead_account_status(cfg, db, lead_id, lead=lead, mark_notified=False)
        if acct_status:
            db.execute("UPDATE seen SET bridge_sms_status='skipped (has_account)' WHERE lead_id=?", (lead_id,))
            db.commit()
            continue
        to_phone = _normalize_us_player_phone(lead_fields(lead).get("phone"))
        if not to_phone:
            db.execute("UPDATE seen SET bridge_sms_status='skipped (non-US or invalid phone)' WHERE lead_id=?", (lead_id,))
            db.commit()
            continue
        purl = minted_urls.get(lead_id)
        if not purl:
            purl, _ = personal_signup_url(cfg, lead, skip_followups=True)
        # Crash-safe atomic lock BEFORE network send so a lead can never be double-texted.
        cur = db.execute(
            "UPDATE seen SET bridge_sms_status='sending' WHERE lead_id=? AND bridge_sms_status IS NULL",
            (lead_id,),
        )
        db.commit()
        if cur.rowcount != 1:
            continue
        try:
            body = _build_player_bridge_sms(lead, purl, followup=False)
            _twilio_send(cfg, to_phone, body)
            db.execute("UPDATE seen SET bridge_sms_status=? WHERE lead_id=?", (f"sent {now().isoformat()}", lead_id))
            db.commit()
            sent += 1
            log_check(f"player signup bridge SMS sent for lead {lead_id}")
        except Exception as e:
            detail = str(e).strip()[:120] or e.__class__.__name__
            db.execute("UPDATE seen SET bridge_sms_status=? WHERE lead_id=?", (f"failed ({detail})", lead_id))
            db.commit()
            log_check(f"player signup bridge SMS failed for lead {lead_id}: {detail}")

    # Optional 1-time 2h follow-up SMS (9am-8pm CT quiet hours only) if still no Smarter.Poker account
    if (cfg.get("PLAYER_BRIDGE_FOLLOWUP_SMS") or "off").lower() == "on" and not _is_player_sms_quiet_hours(current_time):
        frows = db.execute(
            "SELECT lead_id, submitted_at, bridge_sms_status FROM seen "
            "WHERE is_test=0 AND dup_of IS NULL AND status IN ('awaiting_account','alerted') "
            "AND bridge_sms_status LIKE 'sent %' AND bridge_followup_status IS NULL "
            "ORDER BY submitted_at ASC LIMIT 15"
        ).fetchall()
        for lead_id, submitted_at, b_status in frows:
            sent_dt = _parse_iso_utc(b_status.split(" ", 1)[1]) if " " in (b_status or "") else _parse_iso_utc(submitted_at)
            if not sent_dt:
                continue
            age = current_time - sent_dt
            if age < timedelta(hours=2):
                continue
            if age > timedelta(hours=18):
                db.execute("UPDATE seen SET bridge_followup_status='skipped (window elapsed)' WHERE lead_id=?", (lead_id,))
                db.commit()
                continue
            try:
                lead = by_id.get(lead_id) or graph_get(f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
            except RateLimitError:
                raise
            except (AccessError, TransientError):
                continue
            acct_status, _ = _lookup_lead_account_status(cfg, db, lead_id, lead=lead, mark_notified=False)
            if acct_status:
                db.execute("UPDATE seen SET bridge_followup_status='skipped (has_account)' WHERE lead_id=?", (lead_id,))
                db.commit()
                continue
            to_phone = _normalize_us_player_phone(lead_fields(lead).get("phone"))
            if not to_phone:
                db.execute("UPDATE seen SET bridge_followup_status='skipped (non-US or invalid phone)' WHERE lead_id=?", (lead_id,))
                db.commit()
                continue
            purl, _ = personal_signup_url(cfg, lead, skip_followups=True)
            cur = db.execute(
                "UPDATE seen SET bridge_followup_status='sending' WHERE lead_id=? AND bridge_followup_status IS NULL",
                (lead_id,),
            )
            db.commit()
            if cur.rowcount != 1:
                continue
            try:
                body = _build_player_bridge_sms(lead, purl, followup=True)
                _twilio_send(cfg, to_phone, body)
                db.execute("UPDATE seen SET bridge_followup_status=? WHERE lead_id=?", (f"sent {now().isoformat()}", lead_id))
                db.commit()
                sent += 1
                log_check(f"player signup 2h follow-up SMS sent for lead {lead_id}")
            except Exception as e:
                detail = str(e).strip()[:120] or e.__class__.__name__
                db.execute("UPDATE seen SET bridge_followup_status=? WHERE lead_id=?", (f"failed ({detail})", lead_id))
                db.commit()
                log_check(f"player signup 2h follow-up SMS failed for lead {lead_id}: {detail}")
    return sent


def process_conversion_alerts(cfg, db, token=None, by_id=None):
    """Checks recent 14-day real leads against Supabase every CONVERSION_CHECK_MINUTES (zero Meta API calls
    unless a lead actually converted). Texts the owner once with full Form + Answers + @username when a lead
    creates a Smarter.Poker account, and once when they upgrade to VIP.
    First run seeds already-converted historical leads silently (except fresh awaiting_account rows) to prevent backlog blasts."""
    conv_on = (cfg.get("CONVERSION_ALERTS") or "off").lower() == "on"
    req_acct = (cfg.get("REQUIRE_ACCOUNT_FOR_OWNER_SMS") or "off").lower() == "on"
    if not conv_on and not req_acct:
        return 0
    if list_blocker(cfg, db):
        return 0
    mins = max(1, as_int(cfg, "CONVERSION_CHECK_MINUTES"))
    last = get_state(db, "last_conversion_check")
    stale_gap = False
    if last:
        try:
            elapsed_since_last = now() - datetime.fromisoformat(last)
            if elapsed_since_last < timedelta(minutes=mins):
                return 0
            stale_gap = elapsed_since_last > timedelta(hours=2)
        except ValueError:
            stale_gap = True
    cutoff = (now() - timedelta(days=14)).isoformat()
    if conv_on:
        rows = db.execute(
            "SELECT lead_id, ad_name, status, submitted_at FROM seen WHERE is_test=0 AND submitted_at >= ? ORDER BY submitted_at DESC LIMIT 400",
            (cutoff,),
        ).fetchall()
    else:
        rows = db.execute(
            "SELECT lead_id, ad_name, status, submitted_at FROM seen WHERE is_test=0 AND status='awaiting_account' AND submitted_at >= ? ORDER BY submitted_at DESC LIMIT 400",
            (cutoff,),
        ).fetchall()
    set_state(db, "last_conversion_check", now().isoformat())
    if not rows:
        return 0
    ad_by_id = {r[0]: (r[1] or "not provided") for r in rows}
    status_by_id = {r[0]: (r[2] or "") for r in rows}
    submitted_by_id = {r[0]: (r[3] or "") for r in rows}
    try:
        status_map = db_rpc(cfg, "fn_lead_capture_day_status", {"p_lead_ids": list(ad_by_id.keys())})
    except Exception:
        return 0
    if not isinstance(status_map, dict):
        return 0
    raw_signups = get_state(db, "conv_notified_signups") or "[]"
    raw_vips = get_state(db, "conv_notified_vips") or "[]"
    try:
        seen_signups = set(json.loads(raw_signups))
        seen_vips = set(json.loads(raw_vips))
    except ValueError:
        seen_signups, seen_vips = set(), set()
    # Storm circuit-breaker: if CONVERSION_ALERTS is off (awaiting_account-only mode),
    # or was off for >2h, or >5 historical conversions appear at once, never blast old alerted rows.
    pending_conv = sum(
        (1 if (isinstance(st, dict) and st.get("signed_up") and lid not in seen_signups and status_by_id.get(lid) != "awaiting_account") else 0)
        + (1 if (isinstance(st, dict) and st.get("is_vip") and lid not in seen_vips) else 0)
        for lid, st in status_map.items()
    )
    seeded = conv_on and (get_state(db, "conversion_alerts_seeded") == "1") and (not stale_gap) and (pending_conv <= 5)
    sent_count = 0
    new_signups, new_vips = [], []
    by_id = by_id or {}
    for lid, st in status_map.items():
        if not isinstance(st, dict):
            continue
        uname = (st.get("username") or "").strip()
        ad = ad_by_id.get(lid, "not provided")
        was_awaiting = (status_by_id.get(lid) == "awaiting_account")
        if st.get("signed_up") and lid not in seen_signups:
            seen_signups.add(lid)
            new_signups.append(lid)
            signed_ts = _parse_iso_utc(st.get("signed_up_at"))
            sub_ts = _parse_iso_utc(submitted_by_id.get(lid))
            preexisting = (signed_ts is not None and sub_ts is not None and (sub_ts - signed_ts).total_seconds() > 300)
            if preexisting:
                if was_awaiting:
                    db.execute("UPDATE seen SET status='alerted', alerted_at=? WHERE lead_id=? AND status='awaiting_account'",
                               (now().isoformat(), lid))
                    db.commit()
                    log_check(f"skipping owner SMS for lead {lid} (matched pre-existing account, not a new signup)")
                continue
            if seeded or was_awaiting:
                lead_obj = by_id.get(lid)
                if lead_obj is None and token:
                    try:
                        lead_obj = graph_get(f"{cfg['GRAPH_BASE']}/{lid}", token, {"fields": LEAD_FIELDS})
                    except Exception:
                        lead_obj = None
                if lead_obj is not None:
                    acct_lbl = f"CREATED (@{uname})" if uname else "CREATED"
                    if st.get("is_vip"):
                        tier = f" ({st['vip_tier']})" if st.get("vip_tier") else ""
                        acct_lbl = f"CREATED + VIP{tier}" + (f" (@{uname})" if uname else "")
                    full_lines = format_alert(lead_obj, is_test=False, account_status=acct_lbl, account_created_now=True).splitlines()
                    full_body = "\n".join(full_lines[1:]) if len(full_lines) > 1 else "\n".join(full_lines)
                    if was_awaiting:
                        title = "HOT REAL-MONEY PLAYER - ACCOUNT CREATED!" if is_hot_lead(lead_obj) else "NEW KINGS CLUB ACCOUNT CREATED!"
                    else:
                        title = "LEAD SIGNED UP!"
                    notice(cfg, f"conv-signup-{lid}", title, full_body, send_email=False)
                else:
                    info = parse_alert_log_lead(lid) or {}
                    who = f"{info.get('name')} (@{uname})" if info.get("name") and uname else (f"@{uname}" if uname else info.get("name") or f"Lead {lid}")
                    notice(cfg, f"conv-signup-{lid}", "NEW KINGS CLUB ACCOUNT CREATED!",
                           f"Player: {who}\nAccount: CREATED" + (f" (@{uname})" if uname else "") + f"\nAd: {ad}\nLead ID: {lid}",
                           send_email=False)
                if was_awaiting:
                    db.execute("UPDATE seen SET status='alerted', alerted_at=? WHERE lead_id=? AND status='awaiting_account'",
                               (now().isoformat(), lid))
                    db.commit()
                sent_count += 1
        if st.get("is_vip") and lid not in seen_vips:
            seen_vips.add(lid)
            new_vips.append(lid)
            if seeded:
                info = parse_alert_log_lead(lid) or {}
                who = f"{info.get('name')} (@{uname})" if info.get("name") and uname else (f"@{uname}" if uname else info.get("name") or f"Lead {lid}")
                tier = f" ({st['vip_tier']})" if st.get("vip_tier") else ""
                notice(cfg, f"conv-vip-{lid}", "LEAD UPGRADED TO VIP!",
                       f"Player: {who}{tier}\nAd: {ad}\nLead ID: {lid}", send_email=False)
                sent_count += 1
    if new_signups:
        set_state(db, "conv_notified_signups", json.dumps(_append_capped_ids(raw_signups, new_signups)))
    if new_vips:
        set_state(db, "conv_notified_vips", json.dumps(_append_capped_ids(raw_vips, new_vips)))
    if not seeded:
        set_state(db, "conversion_alerts_seeded", "1")
    return sent_count


def _kings_club_feed(cfg, payload):
    """Calls World Hub's x-lead-key-authenticated read-only Kings Club feed. Returns dict or None."""
    url = (cfg.get("KINGS_CLUB_LEAD_FEED_API") or "").strip()
    key = (cfg.get("LEAD_SYNC_KEY") or "").strip()
    if not url or not key or not url.startswith("http"):
        return None
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("x-lead-key", key)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            data = json.loads(r.read().decode("utf-8") or "{}")
            return data if isinstance(data, dict) and data.get("ok") else None
    except Exception:
        return None


def _format_website_signup_sms(row):
    """Formats a crisp SMS alert for a real human Kings Club signup."""
    uname = (row.get("username") or "").strip()
    fname = (row.get("fullName") or "").strip()
    who = f"{fname} (@{uname})" if fname and uname else (f"@{uname}" if uname else fname or "New Player")
    phone = (row.get("phone") or "").strip()
    email = (row.get("email") or "").strip()
    p_tag = "Verified" if row.get("phoneVerified") else "Unverified"
    e_tag = "Verified" if row.get("emailVerified") else "Unverified"
    offer_type = (row.get("offerType") or "").strip().lower()
    offer_lbl = "35K Ticket" if offer_type == "ticket35" else ("25 Chips" if offer_type == "chips25" else "Standard")
    ad_lbl = (row.get("adLabel") or row.get("adId") or "Direct").strip()
    o_status = (row.get("offerStatus") or "").strip().lower()
    wb_status = (row.get("welcomeBackStatus") or "").strip().lower()
    if o_status == "auto_issued":
        status_lbl = f"Auto-Issued ({offer_lbl})"
    elif o_status == "manual_review":
        status_lbl = f"MANUAL REVIEW ({row.get('holdReason') or 'check'})"
    elif wb_status == "awarded":
        status_lbl = "25 Chips Paid"
    elif not row.get("phoneVerified"):
        status_lbl = "Needs Phone Verify"
    elif not row.get("emailVerified"):
        status_lbl = "Needs Email Verify"
    else:
        status_lbl = o_status or "Joined"
    lines = [
        f"Player: {who}",
        f"Phone: {phone or 'none'} [{p_tag}]",
        f"Email: {email or 'none'} [{e_tag}]",
        f"Offer: {offer_lbl} | Ad: {ad_lbl}",
        f"Status: {status_lbl}",
    ]
    return "\n".join(lines)


def _parse_iso_utc(raw):
    """Parses ISO-8601 timestamps from Supabase/Meta into timezone-aware UTC datetimes."""
    s = str(raw or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    elif re.search(r"[+-]\d{2}$", s):
        s = s + ":00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _is_within_text_delay(row_ts, text_delay_s, item_key, first_seen_map, current_time):
    """Returns True if the alert should still be held for TEXT_ALERT_DELAY_SECONDS."""
    if text_delay_s <= 0:
        return False
    ts = _parse_iso_utc(row_ts)
    if ts is None:
        raw_seen = first_seen_map.get(item_key)
        ts = _parse_iso_utc(raw_seen) if raw_seen else None
        if ts is None:
            first_seen_map[item_key] = current_time.isoformat()
            return True
    return (current_time - ts).total_seconds() < text_delay_s


def process_website_signup_alerts(cfg, db):
    """Polls direct Website Conversion Kings Club signups & manual reviews (zero Meta API calls).
    Silently seeds historical rows on first run so it never blasts old backlog.
    Honors TEXT_ALERT_DELAY_SECONDS (e.g. 300s = 5 min) before texting the owner so players
    have time to finish picking a username, verifying phone/email, and receiving promo chips."""
    if (cfg.get("WEBSITE_SIGNUP_ALERTS") or "off").lower() != "on":
        return 0
    if not (cfg.get("LEAD_SYNC_KEY") or "").strip():
        return 0
    mins = max(1, as_int(cfg, "WEBSITE_SIGNUP_CHECK_MINUTES"))
    last = get_state(db, "last_website_signup_check")
    if last:
        try:
            if now() - datetime.fromisoformat(last) < timedelta(minutes=mins):
                return 0
        except ValueError:
            pass
    set_state(db, "last_website_signup_check", now().isoformat())
    data = _kings_club_feed(cfg, {"action": "signups", "limit": 60})
    if not data:
        return 0
    raw_signups = get_state(db, "website_notified_signups") or "[]"
    raw_reviews = get_state(db, "website_notified_reviews") or "[]"
    raw_first_seen = get_state(db, "website_alert_first_seen") or "{}"
    try:
        seen_signups = set(json.loads(raw_signups))
        seen_reviews = set(json.loads(raw_reviews))
    except ValueError:
        seen_signups, seen_reviews = set(), set()
    try:
        first_seen_map = json.loads(raw_first_seen)
        if not isinstance(first_seen_map, dict):
            first_seen_map = {}
    except ValueError:
        first_seen_map = {}
    first_seen_before = dict(first_seen_map)
    seeded = get_state(db, "website_signup_alerts_seeded") == "1"
    text_delay_s = max(0, as_int(cfg, "TEXT_ALERT_DELAY_SECONDS"))
    current_time = now()
    sent_count = 0
    new_signups, new_reviews = [], []
    for row in reversed(data.get("signups") or []):
        uid = str(row.get("userId") or "").strip()
        if not uid or uid in seen_signups:
            continue
        # Never text organic/direct signups; only Facebook-ad-attributed signups (real adId) qualify.
        if not str(row.get("adId") or "").strip():
            seen_signups.add(uid)
            new_signups.append(uid)
            continue
        if seeded:
            row_ts = row.get("joinedAt") or row.get("createdAt")
            if _is_within_text_delay(row_ts, text_delay_s, f"signup:{uid}", first_seen_map, current_time):
                continue
        seen_signups.add(uid)
        new_signups.append(uid)
        first_seen_map.pop(f"signup:{uid}", None)
        if seeded:
            notice(cfg, f"web-signup-{uid}", "NEW KINGS CLUB SIGNUP",
                   _format_website_signup_sms(row), send_email=False)
            sent_count += 1
    for rev in reversed(data.get("manualReviews") or []):
        oid = str(rev.get("offerId") or "").strip()
        if not oid or oid in seen_reviews:
            continue
        if seeded:
            rev_ts = rev.get("createdAt")
            if _is_within_text_delay(rev_ts, text_delay_s, f"review:{oid}", first_seen_map, current_time):
                continue
        seen_reviews.add(oid)
        new_reviews.append(oid)
        first_seen_map.pop(f"review:{oid}", None)
        if seeded:
            uname = (rev.get("username") or "").strip()
            fname = (rev.get("fullName") or "").strip()
            who = f"{fname} (@{uname})" if fname and uname else (f"@{uname}" if uname else fname or rev.get("userId"))
            body = (f"Player: {who}\n"
                    f"Phone: {rev.get('phone') or 'none'}\n"
                    f"Offer: {rev.get('offerType') or 'chips25'}\n"
                    f"Reason: {rev.get('holdReason') or 'manual_review'}\n"
                    f"Ad: {rev.get('adLabel') or rev.get('adId') or 'Direct'}")
            notice(cfg, f"web-review-{oid}", "KINGS CLUB MANUAL REVIEW NEEDED", body, send_email=True)
            sent_count += 1
    if new_signups:
        set_state(db, "website_notified_signups", json.dumps(_append_capped_ids(raw_signups, new_signups)))
    if new_reviews:
        set_state(db, "website_notified_reviews", json.dumps(_append_capped_ids(raw_reviews, new_reviews)))
    if first_seen_map != first_seen_before:
        if len(first_seen_map) > 200:
            for old_k in list(first_seen_map.keys())[:-200]:
                first_seen_map.pop(old_k, None)
        set_state(db, "website_alert_first_seen", json.dumps(first_seen_map))
    if not seeded:
        set_state(db, "website_signup_alerts_seeded", "1")
    return sent_count


def _build_per_ad_scorecard_lines(cfg):
    """Combines Meta 24h ad spend with Supabase real-player Kings Club funnel_health."""
    health = _kings_club_feed(cfg, {"action": "funnel_health", "hours": 24})
    if not health:
        return []
    totals = health.get("totals") or {}
    lines = [
        f"Kings Club 24h Real Players: {totals.get('realKingsClubSignups', 0)} joined, "
        f"{totals.get('phoneVerified', 0)} phone-verified, {totals.get('bothVerified', 0)} dual-verified, "
        f"{totals.get('firstHand', 0)} played first hand, {totals.get('purchases', 0)} purchases "
        f"(CAPI ok: {totals.get('capiSent', 0)}, failed: {totals.get('capiFailed', 0)})."
    ]
    spend_by_ad = {}
    token = (cfg.get("META_TOKEN") or "").strip()
    acct = (cfg.get("META_AD_ACCOUNT_ID") or "").strip()
    if token and acct:
        for preset in ("last_24h", "yesterday"):
            try:
                ins = graph_get(f"{cfg['GRAPH_BASE']}/{acct}/insights", token, {
                    "date_preset": preset,
                    "level": "ad",
                    "fields": "ad_id,ad_name,spend,frequency,actions",
                })
                for r in (ins.get("data") or []):
                    aid = str(r.get("ad_id") or "")
                    if not aid:
                        continue
                    acts = {a.get("action_type"): int(float(a.get("value") or 0)) for a in (r.get("actions") or [])}
                    meta_leads = acts.get("lead") or acts.get("onsite_conversion.lead_grouped") or 0
                    spend_by_ad[aid] = {
                        "spend": float(r.get("spend") or 0.0),
                        "name": r.get("ad_name") or aid,
                        "freq": float(r.get("frequency") or 0.0),
                        "meta_leads": meta_leads,
                    }
                break
            except Exception:
                continue
    by_ad_map = {str(r.get("adId")): r for r in (health.get("byAd") or [])}
    all_keys = list(dict.fromkeys(list(spend_by_ad.keys()) + list(by_ad_map.keys())))
    if all_keys:
        lines.append("Per-Ad Scorecard (24h):")
        for aid in all_keys[:12]:
            row = by_ad_map.get(aid) or {}
            m = spend_by_ad.get(aid) or {}
            spend = float(m.get("spend") or 0.0)
            freq = float(m.get("freq") or 0.0)
            label = row.get("label") or m.get("name") or aid
            leads = max(int(row.get("leads") or 0), int(m.get("meta_leads") or 0))
            signups = int(row.get("signups") or 0)
            verified = int(row.get("phoneVerified") or 0)
            first_hand = int(row.get("firstHand") or 0)
            buyers = int(row.get("purchases") or 0)
            cpl = f"${spend / leads:.2f}/lead" if spend > 0 and leads > 0 else "n/a"
            cpv = f"${spend / verified:.2f}/ver" if spend > 0 and verified > 0 else "n/a"
            cpfh = f"${spend / first_hand:.2f}/1stH" if spend > 0 and first_hand > 0 else "n/a"
            freq_s = f" | freq {freq:.2f}" if freq > 0 else ""
            lines.append(
                f"  - {label}: ${spend:.2f}{freq_s} | {leads} leads ({cpl}) | {signups} reg | "
                f"{verified} ver ({cpv}) | {first_hand} 1stH ({cpfh}) | {buyers} buyers"
            )
    return lines


def _check_funnel_and_creative_health(cfg, st):
    """Rate-limited (6h) silent-funnel, broken-creative, and CAPI failure watchdog checks."""
    if (cfg.get("FUNNEL_WATCHDOG_ALERTS") or "on").lower() != "on":
        return
    def _alert_if_due(key, title, msg):
        last_t = st.get(f"funnel_alert_{key}")
        if last_t:
            try:
                if now() - datetime.fromisoformat(last_t) < timedelta(hours=6):
                    return
            except ValueError:
                pass
        st[f"funnel_alert_{key}"] = now().isoformat()
        notice(cfg, now().strftime(f"funnel-{key} %Y-%m-%d %H:%M"), title, msg)

    health = _kings_club_feed(cfg, {"action": "funnel_health", "hours": 6})
    totals = (health or {}).get("totals") or {}
    capi_failed = int(totals.get("capiFailed") or 0)
    if health and capi_failed >= 3:
        _alert_if_due(
            "capi_failures",
            "META CAPI DELIVERY FAILURES",
            f"{capi_failed} Meta CAPI conversion events failed in the last 6 hours "
            f"(sent: {totals.get('capiSent', 0)}). Check META_CAPI_TOKEN and Vercel logs."
        )

    # Midway Union promo wallet floor alert (prevents silent weekend payout stalls)
    promo_chips = totals.get("promoWalletChips")
    promo_floor = int(totals.get("promoWalletFloor") or 10000)
    warn_floor = max(10000, promo_floor)
    if health and promo_chips is not None and int(promo_chips) < warn_floor:
        _alert_if_due(
            "promo_wallet_low",
            "MIDWAY UNION PROMO WALLET LOW",
            f"Midway Union promo wallet is at {int(promo_chips):,} chips "
            f"(safety warning floor: {warn_floor:,}). Top up so KINGS CLUB auto-payouts never stall."
        )

    # Silent SMS OTP stall canary (signups arriving, 0 phone verifications in 6h)
    real_signups_6h = int(totals.get("realKingsClubSignups") or 0)
    phone_verified_6h = int(totals.get("phoneVerified") or 0)
    if health and real_signups_6h >= 3 and phone_verified_6h == 0:
        _alert_if_due(
            "otp_stall",
            "SMS PHONE VERIFICATION STALL (6H)",
            f"{real_signups_6h} real Kings Club signups arrived in the last 6 hours but 0 verified their phone. "
            f"Check Twilio Verify and /hub/verify-phone immediately."
        )

    # Dual-verified auto-payout queue stall canary + ALL CLEAR recovery
    pending_dual = int(totals.get("pendingDualVerified") or 0)
    if health and pending_dual >= 2:
        breakdown = totals.get("stalledBreakdown") or {}
        oldest_min = totals.get("oldestStalledMinutes")
        detail_parts = []
        if isinstance(breakdown, dict) and breakdown:
            reason_summary = ", ".join(f"{k}={v}" for k, v in sorted(breakdown.items()))
            detail_parts.append(f"Reasons: {reason_summary}.")
        if oldest_min is not None:
            detail_parts.append(f"Oldest pending: {int(oldest_min)}m.")
        detail_str = (" " + " ".join(detail_parts)) if detail_parts else ""
        st["funnel_payout_stall_active"] = True
        _alert_if_due(
            "payout_queue_stall",
            "KINGS CLUB AUTO-PAYOUT QUEUE STALLED",
            f"{pending_dual} dual-verified player(s) are still pending auto-payout in the last 6 hours.{detail_str} "
            f"Check /admin/signup-health and Midway Union promo wallet."
        )
    elif health and pending_dual == 0 and st.get("funnel_payout_stall_active"):
        st["funnel_payout_stall_active"] = False
        notice(
            cfg,
            now().strftime("funnel-payout-recovered %Y-%m-%d %H:%M"),
            "KINGS CLUB AUTO-PAYOUT QUEUE RECOVERED",
            "ALL CLEAR: KINGS CLUB dual-verified auto-payout queue is back to 0 pending."
        )

    # Proactive preflight checks: daily cap utilization, pause switches, reconcile cron health
    if health:
        cap_pct = int(totals.get("dailyCapUtilizationPct") or 0)
        today_issued = int(totals.get("todayAutoIssued") or 0)
        daily_cap = int(totals.get("dailyCap") or 100)
        if cap_pct >= 80:
            _alert_if_due(
                "payout_daily_cap_high",
                "KINGS CLUB AUTO-PAYOUT DAILY CAP NEAR LIMIT",
                f"Daily auto-payout usage is at {cap_pct}% ({today_issued}/{daily_cap}). "
                f"Review kings_club_ad_offer_daily_cap on /admin/signup-health before payouts cap out."
            )
        paused_flags = []
        if totals.get("pausedAll"):
            paused_flags.append("paused_all")
        if totals.get("pausedChips25"):
            paused_flags.append("paused_chips25")
        if totals.get("pausedTicket35"):
            paused_flags.append("paused_ticket35")
        if paused_flags:
            _alert_if_due(
                "payout_pause_switch_active",
                "KINGS CLUB AUTO-PAYOUT PAUSE SWITCH ACTIVE",
                f"Auto-payout pause switch(es) active: {', '.join(paused_flags)}. "
                f"Verify this pause is intentional on /admin/signup-health."
            )
        cron_status = str(totals.get("reconcileCronStatus") or "").strip().lower()
        cron_last = totals.get("reconcileCronLastRunAt")
        cron_stale = False
        if cron_last:
            try:
                last_dt = datetime.fromisoformat(str(cron_last).replace("Z", "+00:00"))
                if (datetime.now(timezone.utc) - last_dt) > timedelta(minutes=65):
                    cron_stale = True
            except ValueError:
                pass
        if (cron_status and cron_status not in ("succeeded", "running", "starting")) or cron_stale:
            _alert_if_due(
                "payout_reconcile_cron_unhealthy",
                "KINGS CLUB RECONCILE CRON STALE OR FAILED",
                f"ca-verified-signup-bonus-settle-30m status={cron_status or 'unknown'}, "
                f"last_run={cron_last or 'unknown'}. Check Supabase pg_cron job_run_details."
            )

    token = (cfg.get("META_TOKEN") or "").strip()
    acct = (cfg.get("META_AD_ACCOUNT_ID") or "").strip()
    if not (token and acct):
        return

    # Ad account billing / settlement / disable / spend-cap check (prevents silent 0-lead days)
    acct_active = False
    try:
        acct_info = graph_get(f"{cfg['GRAPH_BASE']}/{acct}", token, {
            "fields": "account_status,disable_reason,amount_spent,spend_cap,balance,currency",
        })
        st_code = int(acct_info.get("account_status") or 0)
        acct_active = (st_code == 1)
        bal_usd = float(acct_info.get("balance") or 0) / 100.0
        spent_usd = float(acct_info.get("amount_spent") or 0) / 100.0
        cap_usd = float(acct_info.get("spend_cap") or 0) / 100.0
        if st_code and st_code != 1:
            st_names = {
                2: "DISABLED",
                3: "UNSETTLED (BILLING / FAILED PAYMENT)",
                7: "PENDING_RISK_REVIEW",
                8: "PENDING_SETTLEMENT",
                9: "IN_GRACE_PERIOD",
                100: "PENDING_CLOSURE",
                101: "CLOSED",
            }
            st_label = st_names.get(st_code, f"STATUS_{st_code}")
            _alert_if_due(
                "ad_account_billing_hold",
                "META AD ACCOUNT PAUSED - BILLING / STATUS HOLD",
                f"Ad account {acct} is {st_label} (balance due: ${bal_usd:.2f}). "
                f"All ads are frozen until resolved in Meta Billing & Payments: "
                f"https://business.facebook.com/billing_hub/accounts/details?asset_id={acct.replace('act_', '')}"
            )
        elif cap_usd > 0 and spent_usd >= cap_usd * 0.90:
            _alert_if_due(
                "ad_account_spend_cap",
                "META AD ACCOUNT NEAR SPEND CAP",
                f"Ad account {acct} has spent ${spent_usd:.2f} of its ${cap_usd:.2f} spend cap. "
                f"Raise or reset the spend cap in Meta Billing so ad delivery does not pause."
            )
    except Exception:
        pass

    active_ad_ids = set()
    try:
        ads_resp = graph_get(f"{cfg['GRAPH_BASE']}/{acct}/ads", token, {
            "filtering": json.dumps([{"field": "effective_status", "operator": "IN", "value": ["ACTIVE", "DISAPPROVED", "WITH_ISSUES"]}]),
            "fields": "id,name,effective_status,campaign{name},creative{id,object_type,url_tags,object_story_spec}",
            "limit": 50,
        })
        broken_ads = []
        rejected_ads = []
        no_form_ads = []
        lead_form_ads_count = 0
        missing_tags = 0
        for ad in (ads_resp.get("data") or []):
            eff = str(ad.get("effective_status") or "").upper()
            if eff in ("DISAPPROVED", "WITH_ISSUES"):
                rejected_ads.append(f"{ad.get('name') or ad.get('id')} ({eff})")
                continue
            if eff == "ACTIVE" and ad.get("id"):
                active_ad_ids.add(str(ad.get("id")))
            cr = ad.get("creative") or {}
            oss = cr.get("object_story_spec") or {}
            vd = oss.get("video_data") or {}
            ld = oss.get("link_data") or {}
            cta_val = ((vd.get("call_to_action") or ld.get("call_to_action") or {}).get("value") or {})
            is_lead_form_ad = bool(cta_val.get("lead_gen_form_id"))
            if eff == "ACTIVE":
                if is_lead_form_ad:
                    lead_form_ads_count += 1
                else:
                    camp_nm = ((ad.get("campaign") or {}).get("name") or "").strip()
                    ad_nm = (ad.get("name") or ad.get("id") or "unknown").strip()
                    no_form_ads.append(f"{ad_nm} ({camp_nm})" if camp_nm else ad_nm)
            msg_txt = (vd.get("message") or ld.get("message") or "").strip()
            if (cr.get("object_type") == "SHARE" and not vd) or not msg_txt:
                broken_ads.append(ad.get("name") or ad.get("id"))
            if not is_lead_form_ad and not (cr.get("url_tags") or "").strip():
                missing_tags += 1
        if no_form_ads:
            sample_nf = ", ".join(no_form_ads[:4]) + (f" (+{len(no_form_ads) - 4} more)" if len(no_form_ads) > 4 else "")
            _alert_if_due(
                "funnel_drift_no_form",
                "META ADS FUNNEL DRIFT - NO-FORM AD ACTIVE",
                f"{len(no_form_ads)} active Meta ad(s) have NO Instant Lead Form (sending clicks off-funnel): {sample_nf}. "
                f"Pause no-form campaigns and keep Instant Form campaigns active."
            )
        if acct_active and lead_form_ads_count == 0 and isinstance(ads_resp.get("data"), list):
            _alert_if_due(
                "funnel_drift_no_instant_forms",
                "META ADS FUNNEL DRIFT - ZERO INSTANT FORM ADS ACTIVE",
                f"Ad account {acct} is ACTIVE but 0 Instant Lead Form ads are currently running. "
                f"Re-enable your Instant Form campaigns in Meta Ads Manager immediately."
            )
        if rejected_ads:
            sample_rej = ", ".join(rejected_ads[:4]) + (f" (+{len(rejected_ads) - 4} more)" if len(rejected_ads) > 4 else "")
            _alert_if_due(
                "rejected_ads",
                "META AD DISAPPROVED OR FLAGGED",
                f"{len(rejected_ads)} Meta ad(s) need attention: {sample_rej}. Check Meta Ads Manager."
            )
        if broken_ads:
            sample = ", ".join(broken_ads[:4]) + (f" (+{len(broken_ads) - 4} more)" if len(broken_ads) > 4 else "")
            _alert_if_due(
                "broken_creatives",
                "META ADS MISSING VIDEO OR COPY",
                f"{len(broken_ads)} active Meta ad(s) are serving without video or ad copy: {sample}. "
                f"Active ads missing url_tags: {missing_tags}. Restore creatives in Meta Ads Manager."
            )
        elif missing_tags > 0:
            _alert_if_due(
                "missing_url_tags",
                "META ADS MISSING UTM TRACKING TAGS",
                f"{missing_tags} active Meta ad(s) have blank url_tags so per-ad offer/ROI tracking is blind. "
                f"Restore utm_content={{{{ad.id}}}} in Meta Ads Manager."
            )
    except Exception:
        pass

    # Per-ad wasted spend canary (>= $25 over matching 72h window on ACTIVE ads with 0 verified players)
    try:
        health_72h = _kings_club_feed(cfg, {"action": "funnel_health", "hours": 72})
        by_ad_72 = {str(r.get("adId")): r for r in ((health_72h or {}).get("byAd") or [])}
        ins_ad = graph_get(f"{cfg['GRAPH_BASE']}/{acct}/insights", token, {
            "date_preset": "last_3d",
            "level": "ad",
            "fields": "ad_id,ad_name,spend,frequency,actions",
        })
        bleeders = []
        cpl_spikes = []
        fatigued_ads = []
        for r in (ins_ad.get("data") or []):
            aid = str(r.get("ad_id") or "")
            sp = float(r.get("spend") or 0.0)
            freq = float(r.get("frequency") or 0.0)
            if not aid:
                continue
            if active_ad_ids and aid not in active_ad_ids:
                continue
            name = r.get("ad_name") or aid
            acts = {a.get("action_type"): int(float(a.get("value") or 0)) for a in (r.get("actions") or [])}
            meta_leads = acts.get("lead") or acts.get("onsite_conversion.lead_grouped") or 0
            if sp >= 15.0 and meta_leads > 0 and (sp / meta_leads) > 2.25:
                cpl_spikes.append(f"{name} (${sp / meta_leads:.2f}/lead on ${sp:.2f})")
            elif sp >= 15.0 and meta_leads == 0:
                cpl_spikes.append(f"{name} ($0 leads on ${sp:.2f})")
            if freq >= 2.2 and sp >= 10.0:
                fatigued_ads.append(f"{name} (freq {freq:.2f})")
            if sp < 25.0:
                continue
            row = by_ad_72.get(aid)
            if row is not None and int(row.get("phoneVerified") or 0) == 0:
                bleeders.append(f"{name} (${sp:.2f}, 0 verified in 72h)")
        if bleeders:
            _alert_if_due(
                "ad_bleeder",
                "HIGH-SPEND AD WITH ZERO VERIFIED PLAYERS",
                f"Active Meta ad(s) spent >= $25 in 72h with 0 verified Kings Club players: {', '.join(bleeders[:3])}."
            )
        if cpl_spikes:
            _alert_if_due(
                "cpl_spike",
                "META AD CPL SPIKE (> $2.25/LEAD)",
                f"Active Meta ad(s) exceeded $2.25 CPL over last 3d: {', '.join(cpl_spikes[:3])}. Review or rotate creative."
            )
        if fatigued_ads:
            _alert_if_due(
                "creative_fatigue",
                "META AD CREATIVE FATIGUE (FREQ >= 2.2)",
                f"Active Meta ad(s) reached frequency >= 2.2 over last 3d: {', '.join(fatigued_ads[:3])}. Rotate fresh hook before CPL rises."
            )
    except Exception:
        pass

    if health and int(totals.get("realKingsClubSignups") or 0) == 0:
        try:
            ins = graph_get(f"{cfg['GRAPH_BASE']}/{acct}/insights", token, {
                "date_preset": "today",
                "level": "account",
                "fields": "spend",
            })
            spend_today = sum(float(r.get("spend") or 0.0) for r in (ins.get("data") or []))
            if spend_today >= 15.0:
                _alert_if_due(
                    "silent_funnel",
                    "META SPENDING WITH ZERO SIGNUPS (6H)",
                    f"Meta Ads spent ${spend_today:.2f} today but 0 real human Kings Club signups arrived in the last 6 hours. "
                    f"Check smarter.poker/i/ZG9YGMZ and Facebook OAuth immediately."
                )
        except Exception:
            pass


OFFMAC_BACKUP_FILES = ("lead_watcher.py", "watchdog.py", "test_run.py", "install.sh", "RUNBOOK.txt", "logo.png")


def sync_offmac_backup(cfg, db):
    """Daily (and per-version) sanitized backup of code + seen.db to external archive dir (e.g. SSD2).
    NEVER copies .env, secrets, or alerts.log (PII). Actively removes any stray .env if present."""
    raw_dir = (cfg.get("BACKUP_ARCHIVE_DIR") or "").strip()
    if not raw_dir:
        return False
    dest = Path(raw_dir)
    if not dest.parent.exists():
        return False
    today = now().astimezone(CHICAGO).strftime("%Y-%m-%d")
    tag = f"{today}|v{VERSION}"
    if get_state(db, "last_offmac_backup") == tag and (dest / "lead_watcher.py").exists():
        return False
    try:
        dest.mkdir(parents=True, exist_ok=True)
        script_dir = Path(__file__).resolve().parent
        for fname in OFFMAC_BACKUP_FILES:
            src = (HOME / fname) if (HOME / fname).is_file() else (script_dir / fname)
            if src.is_file():
                tmp = dest / f"{fname}.tmp"
                shutil.copy2(src, tmp)
                os.replace(tmp, dest / fname)
        # Clean SQLite online backup of seen.db (IDs/status only, zero PII)
        db_tmp = dest / "seen.backup.db.tmp"
        dst_conn = sqlite3.connect(db_tmp)
        try:
            db.backup(dst_conn)
        finally:
            dst_conn.close()
        os.replace(db_tmp, dest / "seen.backup.db")
        # Hard security invariant: never allow any .env file in the archive backup directory
        for stray in dest.glob(".env*"):
            try:
                stray.unlink()
            except OSError:
                pass
        set_state(db, "last_offmac_backup", tag)
        log_check(f"off-Mac sanitized backup updated ({dest} | v{VERSION})")
        return True
    except OSError:
        return False


def run_check(cfg, db, baseline=False, cache=None, fast_tick=False, force_test_leads=False):
    """One check. Returns 0 when Meta was read successfully."""
    audit_pending_sms_sids(cfg, db)
    if fast_tick:
        set_state(db, "last_run_at", now().isoformat())
    problem = token_problem(cfg["META_TOKEN"])
    if problem:
        handle_failure(cfg, db, problem, True)
        return 1
    cd_raw = get_state(db, "meta_cooldown_until")
    if cd_raw:
        try:
            cd_until = datetime.fromisoformat(cd_raw)
            if now() < cd_until:
                log_check(f"cooling down from Meta rate limit until {chicago(cd_until)} (skipping API call)")
                return 0
        except ValueError:
            pass
    last_ok = get_state(db, "last_success")
    since = datetime.fromisoformat(last_ok) - timedelta(hours=OVERLAP_HOURS) if last_ok else None
    try:
        token = (cache.get("token") if (fast_tick and cache and cache.get("token")) else None) or page_token(cfg)
        leads, form_ids, form_problems = fetch_all_leads(cfg, token, since, db, cache=cache)
    except RateLimitError as e:
        streak = int(get_state(db, "rate_limit_streak", "0")) + 1
        set_state(db, "rate_limit_streak", streak)
        wait_mins = min(15, 5 * streak)
        cd_until = now() + timedelta(minutes=wait_mins)
        set_state(db, "meta_cooldown_until", cd_until.isoformat())
        handle_failure(cfg, db, f"{e} (cooling down {wait_mins}m until {chicago(cd_until)})", False)
        return 1
    except AccessError as e:
        if cache is not None:
            cache.pop("token", None)
        handle_failure(cfg, db, str(e), True)
        return 1
    except TransientError as e:
        handle_failure(cfg, db, str(e), False)
        return 1
    set_state(db, "meta_cooldown_until", None)
    set_state(db, "rate_limit_streak", 0)
    if _META_USAGE.get("max_pct", 0) > 0:
        set_state(db, "meta_usage_pct", f"{_META_USAGE['max_pct']:.1f}")
        set_state(db, "meta_usage_at", _META_USAGE.get("updated_at") or now().isoformat())
    test_ids = set()
    fast_mode = cfg.get("FAST_LEAD_FETCH", "off").lower() == "on"
    check_tests = force_test_leads or (not (fast_tick and fast_mode))
    if check_tests and fast_mode and not force_test_leads:
        last_tc = get_state(db, "last_test_leads_check")
        if last_tc:
            try:
                if now() - datetime.fromisoformat(last_tc) < timedelta(minutes=60):
                    check_tests = False
            except ValueError:
                pass
    if check_tests:
        for fid in form_ids:
            try:
                for t in fetch_test_leads(cfg, token, fid):
                    test_ids.add(t["id"])
                    if t["id"] not in {l["id"] for l in leads}:
                        leads.append(t)
            except (AccessError, TransientError):
                pass    # test leads are a bonus; real leads were read fine
        if fast_mode:
            set_state(db, "last_test_leads_check", now().isoformat())

    blind_since = get_state(db, "blind_since")
    if blind_since and get_state(db, "last_blind_alert"):
        notice(cfg, now().strftime("recovered %Y-%m-%d %H:%M"), "LEAD WATCHER CAN SEE AGAIN",
               f"Access is back. It was blind from {chicago(datetime.fromisoformat(blind_since))}. "
               f"Any leads that arrived meanwhile are alerting now.")
    for k in ("blind_since", "last_blind_alert"):
        set_state(db, k, None)
    set_state(db, "consecutive_failures", 0)

    recovery = get_state(db, "recovery")
    if recovery == "baseline":
        baseline = True     # the seen list was lost with no backup: mark what exists as seen, alert nobody twice
    if recovery:
        notice(cfg, now().strftime("recovery %Y-%m-%d %H:%M"), "LEAD WATCHER REPAIRED ITS SEEN LIST",
               ("The list of leads already alerted was damaged and has been restored from the last daily backup. "
                "Leads from since that backup may alert once more, marked as possible repeats. Nobody gets a "
                "second welcome email." if recovery == "restored" else
                "The list of leads already alerted was lost and there was no backup. To avoid texting and "
                "emailing everyone again, the leads currently on the form were marked as seen without alerts. "
                "Check the Leads list in Meta Business Suite for anyone from the last few hours.")
               + f" Detail: {get_state(db, 'recovery_detail', '')}")
    by_id, new = {l["id"]: l for l in leads}, 0
    if cache is not None:
        cache["token"] = token
        cache["by_id"] = by_id
    for lead in leads:
        is_test = int(lead["id"] in test_ids or looks_like_test(lead))
        if db.execute("SELECT 1 FROM seen WHERE lead_id=?", (lead["id"],)).fetchone():
            continue
        fp = None if is_test else fingerprint(db, lead_fields(lead)["email"])
        dup = db.execute("SELECT lead_id FROM seen WHERE email_fp=? AND is_test=0 ORDER BY submitted_at LIMIT 1",
                         (fp,)).fetchone() if fp else None
        db.execute(
            "INSERT INTO seen(lead_id, submitted_at, first_seen_at, status, ad_name, ad_id, is_test, email_fp, dup_of) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (lead["id"], lead["created_time"], now().isoformat(),
             "baseline" if baseline else "pending", lead.get("ad_name") or "", lead.get("ad_id") or "", is_test, fp,
             dup[0] if dup else ("recovery" if recovery == "restored" else None)))
        new += 1
    db.commit()

    alerted, pre_listed, failed = 0, 0, []
    broken_channels = {}
    minted_urls = {}
    minted_email_urls = {}
    text_delay_s = max(0, as_int(cfg, "TEXT_ALERT_DELAY_SECONDS"))
    pending = db.execute("SELECT lead_id, delivered, attempts, is_test, dup_of, first_seen_at FROM seen "
                         "WHERE status='pending' ORDER BY submitted_at").fetchall()
    for lead_id, delivered_json, attempts, is_test, dup_of, first_seen_at in pending:
        delivered = json.loads(delivered_json)
        try:
            lead = by_id.get(lead_id) or graph_get(
                f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
        except RateLimitError:
            raise
        except (AccessError, TransientError) as e:
            next_tries = (attempts or 0) + 1
            db.execute("UPDATE seen SET attempts=?, status=? WHERE lead_id=?",
                       (next_tries, "failed" if next_tries >= 20 else "pending", lead_id))
            db.commit()
            failed.append(f"{lead_id}: could not re-read lead ({e})")
            continue
        by_id[lead_id] = lead
        note = ("Note: this may be a repeat alert (the seen list was restored from a backup)"
                if dup_of == "recovery" else
                "Note: same email as an earlier lead, so this is probably the same person" if dup_of else "")
        personal_url = ""
        acct_status = ""
        acct_meta = {}
        if not is_test:
            # Upsert + check existing Smarter.Poker account BEFORE minting prefill link so Resend follow-ups
            # are never scheduled for existing accounts, VIPs, or repeat leads.
            acct_status, pre_add = _lookup_lead_account_status(cfg, db, lead_id, lead=lead, meta_out=acct_meta)
            pre_listed += pre_add
            # Skip printing a cold signup link if the player already signed up, BUT still sync
            # ad_id/ad_name/form_id into meta_lead_ads_intake once (with skip_followups=True) so
            # fast 1-click Thank-You-button signups never lose ad attribution in funnel_health.
            if not acct_status:
                purl, is_personal = personal_signup_url(
                    cfg, lead, skip_followups=bool(dup_of), email_urls_out=minted_email_urls
                )
                if is_personal:
                    personal_url = purl
                    minted_urls[lead_id] = purl
            elif not attempts:
                personal_signup_url(cfg, lead, skip_followups=True)
        # Owner policy (Dan Dec 25-26, 2026): when REQUIRE_ACCOUNT_FOR_OWNER_SMS=on:
        # 1. NEVER text Dan an unconverted lead ("Not created yet") — hold quietly in awaiting_account until they create a new account.
        # 2. NEVER text Dan a pre-existing account (already signed up before this lead, repeat lead, or "Yes, I already play") — log to file only.
        # Texts are strictly for genuinely NEW accounts that need to be welcomed/texted.
        require_acct_for_owner = (cfg.get("REQUIRE_ACCOUNT_FOR_OWNER_SMS") or "off").lower() == "on"
        if require_acct_for_owner and not is_test and acct_status and _is_preexisting_account(lead, acct_meta, dup_of):
            if "file" not in delivered:
                write_alert_file(f"[lead {lead_id}]", format_alert(lead, False, note=note,
                                                                   signup_url=personal_url, account_status=acct_status))
                delivered.append("file")
            db.execute("UPDATE seen SET delivered=?, status='alerted', alerted_at=? WHERE lead_id=?",
                       (json.dumps(delivered), now().isoformat(), lead_id))
            db.commit()
            log_check(f"skipping owner SMS for lead {lead_id} (pre-existing account, not a new signup)")
            continue
        if require_acct_for_owner and not is_test and not acct_status:
            if "file" not in delivered:
                write_alert_file(f"[lead {lead_id}]", format_alert(lead, False, note=note,
                                                                   signup_url=personal_url, account_status=""))
                delivered.append("file")
            db.execute("UPDATE seen SET delivered=?, status='awaiting_account' WHERE lead_id=?",
                       (json.dumps(delivered), lead_id))
            db.commit()
            log_check(f"holding owner SMS for lead {lead_id} (awaiting Smarter.Poker account creation)")
            continue
        body = format_alert(lead, bool(is_test), retry=attempts > 0 and bool(delivered), note=note,
                            signup_url=personal_url, account_status=acct_status,
                            account_created_now=bool(require_acct_for_owner and acct_status and not is_test))
        title = "TEST lead (not a real player)" if is_test else "New Smarter Poker lead"
        ok = True
        text_deferred = False
        text_failed = False
        elapsed_since_seen = None
        if text_delay_s > 0 and not is_test and first_seen_at:
            try:
                elapsed_since_seen = (now() - datetime.fromisoformat(first_seen_at)).total_seconds()
            except ValueError:
                elapsed_since_seen = None
        for ch in channels(cfg):
            if ch in delivered:
                continue
            if (ch in ("sms", "imessage") and text_delay_s > 0 and not is_test
                    and not (require_acct_for_owner and acct_status)
                    and elapsed_since_seen is not None and elapsed_since_seen < text_delay_s):
                ok = False
                text_deferred = True
                continue
            if ch in broken_channels:
                ok = False
                text_failed = True
                detail = broken_channels[ch]
                failed.append(f"{lead_id}: {ch} delivery failed ({detail})")
                if (ch in ("imessage", "sms")
                        and cfg.get("IMESSAGE_EMAIL_FALLBACK", "on").lower() == "on"
                        and "email_fallback" not in delivered
                        and "email" not in delivered):
                    fb_to = (cfg.get("ALERT_EMAIL_TO") or cfg.get("NOTICE_EMAIL_TO") or "").strip()
                    if fb_to and cfg.get("SMTP_PASSWORD"):
                        try:
                            fb_cfg = dict(cfg, ALERT_EMAIL_TO=fb_to)
                            fb_body = (f"[Automatic email fallback: text alert failed — {detail}]\n\n"
                                       + body)
                            send("email", fb_cfg, f"{title} (text fallback)", fb_body)
                            delivered.append("email_fallback")
                            db.execute("UPDATE seen SET delivered=? WHERE lead_id=?", (json.dumps(delivered), lead_id))
                            db.commit()
                        except Exception:
                            pass
                continue
            try:
                if ch == "file":
                    write_alert_file(f"[lead {lead_id}]", format_alert(lead, bool(is_test), note=note,
                                                                       signup_url=personal_url, account_status=acct_status))
                else:
                    res = send(ch, cfg, title, body)
                    if ch in ("sms", "imessage") and isinstance(res, tuple) and len(res) == 2:
                        msid, confirmed = res
                        if msid and not confirmed:
                            try:
                                pend = json.loads(get_state(db, "pending_sms_sids") or "{}")
                            except ValueError:
                                pend = {}
                            pend[lead_id] = {"sid": msid, "at": now().isoformat()}
                            set_state(db, "pending_sms_sids", json.dumps(pend))
                delivered.append(ch)
                db.execute("UPDATE seen SET delivered=? WHERE lead_id=?", (json.dumps(delivered), lead_id))
                db.commit()
            except Exception as e:
                ok = False
                text_failed = True
                detail = str(e).strip() or e.__class__.__name__
                broken_channels[ch] = detail
                failed.append(f"{lead_id}: {ch} delivery failed ({detail})")
                if (ch in ("imessage", "sms")
                        and cfg.get("IMESSAGE_EMAIL_FALLBACK", "on").lower() == "on"
                        and "email_fallback" not in delivered
                        and "email" not in delivered):
                    fb_to = (cfg.get("ALERT_EMAIL_TO") or cfg.get("NOTICE_EMAIL_TO") or "").strip()
                    if fb_to and cfg.get("SMTP_PASSWORD"):
                        try:
                            fb_cfg = dict(cfg, ALERT_EMAIL_TO=fb_to)
                            fb_body = (f"[Automatic email fallback: text alert failed — {detail}]\n\n"
                                       + body)
                            send("email", fb_cfg, f"{title} (text fallback)", fb_body)
                            delivered.append("email_fallback")
                            db.execute("UPDATE seen SET delivered=? WHERE lead_id=?", (json.dumps(delivered), lead_id))
                            db.commit()
                        except Exception:
                            pass
        if text_deferred and not text_failed:
            # Intentionally holding text for TEXT_ALERT_DELAY_SECONDS: keep status='pending' without counting as a failure.
            db.execute("UPDATE seen SET status='pending' WHERE lead_id=?", (lead_id,))
        else:
            db.execute("UPDATE seen SET attempts=attempts+1, status=?, alerted_at=? WHERE lead_id=?",
                       ("alerted" if ok else "pending", now().isoformat() if ok else None, lead_id))
        db.commit()
        alerted += ok

    # Sync real leads to Supabase BEFORE welcome emails so cross-system welcome_claim sees every row.
    listed = pre_listed + sync_contacts(cfg, db, token, by_id, failed)

    # Welcome emails: real leads only, once each, never before the alert went out,
    # guarded by signup-link health check + atomic cross-system welcome_claim.
    welcomed, wb = 0, welcome_blocker(cfg)
    if not wb and not baseline:
        link_err = signup_link_problem(cfg, db)
        if link_err:
            failed.append(f"signup link health check failed ({link_err})")
            notice_once_a_day(cfg, db, "signup-link-broken", "SIGNUP LINK IS BROKEN",
                              f"Welcome emails are paused because {cfg['SIGNUP_URL']} failed its health check: "
                              f"{link_err}. Leads stay queued and alerts are not affected.")
        else:
            set_state(db, "daily_notice_signup-link-broken", None)
            rows = db.execute("SELECT lead_id, is_test FROM seen WHERE (status IN ('alerted','awaiting_account') OR delivered LIKE '%\"file\"%') "
                              "AND welcome_status IS NULL AND welcome_attempts < 3").fetchall()
            use_claim = not list_blocker(cfg, db)
            for lead_id, is_test in rows:
                try:
                    lead = by_id.get(lead_id) or graph_get(
                        f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
                except RateLimitError:
                    raise
                except (AccessError, TransientError):
                    continue
                repeat = db.execute("SELECT dup_of FROM seen WHERE lead_id=?", (lead_id,)).fetchone()[0]
                if repeat or not can_email(lead, bool(is_test)):
                    db.execute("UPDATE seen SET welcome_status=? WHERE lead_id=?",
                               ("skipped (after a seen-list recovery)" if repeat == "recovery" else
                                "skipped (same person as an earlier lead)" if repeat
                                else "skipped (test lead or unusable email)", lead_id))
                    db.commit()
                    continue
                age = now() - parse_time(db.execute("SELECT submitted_at FROM seen WHERE lead_id=?",
                                                     (lead_id,)).fetchone()[0])
                if age > timedelta(hours=72):
                    db.execute("UPDATE seen SET welcome_status='skipped (more than 3 days late)' WHERE lead_id=?",
                               (lead_id,))
                    db.commit()
                    continue
                claimed_in_db = False
                if use_claim:
                    try:
                        claim = db_rpc(cfg, "fn_lead_capture_welcome_claim",
                                       {"p_lead_id": lead_id, "p_source": "mac_watcher"})
                    except ListSyncError as e:
                        # Fail closed: wait safely rather than risking a double-email or emailing an opt-out.
                        failed.append(f"{lead_id}: welcome claim deferred ({e})")
                        break
                    if claim == "not_synced":
                        failed.append(f"{lead_id}: welcome claim deferred (lead not synced to DB yet)")
                        continue
                    if claim in ("already_sent", "has_account", "suppressed"):
                        db.execute("UPDATE seen SET welcome_status=? WHERE lead_id=?",
                                   (f"skipped ({claim})", lead_id))
                        db.commit()
                        continue
                    claimed_in_db = (claim == "claimed")
                # Mark it "sending" BEFORE sending. A crash mid-send leaves it "sending" for good, which is
                # never retried, so a lead can never get two emails. Known pre-send failures release the claim.
                db.execute("UPDATE seen SET welcome_attempts=welcome_attempts+1, welcome_status='sending' "
                           "WHERE lead_id=?", (lead_id,))
                db.commit()

                def _release_claim():
                    if claimed_in_db:
                        try:
                            db_rpc(cfg, "fn_lead_capture_welcome_unclaim",
                                   {"p_lead_id": lead_id, "p_source": "mac_watcher"})
                        except ListSyncError:
                            pass

                try:
                    send_url = minted_email_urls.get(lead_id) or minted_urls.get(lead_id)
                    if not send_url:
                        send_url, _ = personal_signup_url(cfg, lead, prefer_email_url=True)
                    send_welcome(cfg, lead, signup_url=send_url)
                    db.execute("UPDATE seen SET welcome_status=? WHERE lead_id=?",
                               (f"sent {now().isoformat()}", lead_id))
                    welcomed += 1
                except WelcomeTemplateError as e:
                    # The email itself is wrong. Release DB claim and send to nobody until fixed.
                    _release_claim()
                    db.execute("UPDATE seen SET welcome_status=NULL, welcome_attempts=welcome_attempts-1 "
                               "WHERE lead_id=?", (lead_id,))
                    db.commit()
                    failed.append(f"{lead_id}: welcome email failed its quality check ({e})")
                    notice_once_a_day(cfg, db, "welcome-blocked", "WELCOME EMAIL BLOCKED",
                                      f"The welcome email failed its own quality check, so it is not being sent to "
                                      f"anyone: {e}. Lead alerts are not affected.")
                    break
                except MAIL_SYSTEM_ERRORS as e:
                    # The mailbox or network is the problem, not this lead: release claim, keep queued, tell owner.
                    _release_claim()
                    db.execute("UPDATE seen SET welcome_status=NULL, welcome_attempts=welcome_attempts-1 "
                               "WHERE lead_id=?", (lead_id,))
                    db.commit()
                    failed.append(f"{lead_id}: welcome email failed ({e.__class__.__name__})")
                    notice_once_a_day(cfg, db, "welcome-failing", "WELCOME EMAILS ARE FAILING",
                                      f"The mail server would not send ({e.__class__.__name__}). The usual cause is a "
                                      f"changed mailbox password: delete the SMTP_PASSWORD line in the settings file "
                                      f"and run install.sh. Leads stay queued for up to 3 days. Lead alerts are not "
                                      f"affected.")
                    break
                except Exception as e:
                    _release_claim()
                    tries = db.execute("SELECT welcome_attempts FROM seen WHERE lead_id=?", (lead_id,)).fetchone()[0]
                    db.execute("UPDATE seen SET welcome_status=? WHERE lead_id=?",
                               ("failed (gave up after 3 tries)" if tries >= 3 else None, lead_id))
                    failed.append(f"{lead_id}: welcome email failed ({e.__class__.__name__})")
                db.commit()
    elif baseline:
        db.execute("UPDATE seen SET welcome_status='skipped (baseline)' WHERE status='baseline' "
                   "AND welcome_status IS NULL")
        db.commit()

    bridge_sms_sent = 0 if baseline else process_player_bridge_sms(cfg, db, token, by_id, minted_urls=minted_urls)
    stopped = process_stop_replies(cfg, db)
    followed_up = process_followups(cfg, db)
    conv_alerts = process_conversion_alerts(cfg, db, token=token, by_id=by_id)
    web_alerts = process_website_signup_alerts(cfg, db)
    # Periodic lightweight Supabase heartbeat (every 4h) so cloud >6h silence canary never false-alarms overnight.
    if not list_blocker(cfg, db):
        if listed or welcomed or stopped or followed_up or conv_alerts or web_alerts:
            set_state(db, "last_db_heartbeat", now().isoformat())
        else:
            last_hb = get_state(db, "last_db_heartbeat")
            hb_due = True
            if last_hb:
                try:
                    hb_due = now() - datetime.fromisoformat(last_hb) >= timedelta(hours=4)
                except ValueError:
                    hb_due = True
            if hb_due:
                try:
                    db_rpc(cfg, "fn_lead_capture_stats", {})
                    set_state(db, "last_db_heartbeat", now().isoformat())
                except ListSyncError:
                    pass
    for ch in channels(cfg)[1:]:
        ch_fails = [f for f in failed if f": {ch} delivery failed" in f]
        if ch_fails:
            streak = int(get_state(db, f"fail_streak_{ch}", "0")) + 1
            set_state(db, f"fail_streak_{ch}", streak)
            hard_text = ((ch == "imessage" and any("Messages error" in f for f in ch_fails))
                         or (ch == "sms" and any("Twilio SMS" in f for f in ch_fails)))
            if streak >= (1 if hard_text else 3):
                extra = ""
                if ch == "sms":
                    extra = (f" Last error: {ch_fails[-1].split('delivery failed ', 1)[-1]}. "
                             f"Check Twilio account/number status. Lead details are being emailed as a fallback when possible.")
                elif ch == "imessage":
                    extra = (f" Last error: {ch_fails[-1].split('delivery failed ', 1)[-1]}. "
                             f"Check iPhone Settings -> Messages -> Send & Receive for {cfg['IMESSAGE_TO']} "
                             f"(or Messages on the Mac). Lead details are being emailed as a fallback when possible.")
                else:
                    extra = " If this is text messages, open Messages on the Mac and make sure it is signed in."
                notice_once_a_day(cfg, db, f"channel-{ch}", "LEAD ALERTS ARE NOT GETTING THROUGH",
                                  f"The '{ch}' alert route has failed {streak} check(s) in a row. Leads are still "
                                  f"recorded on the Mac and will be re-sent when it works again.{extra}")
        elif pending:
            set_state(db, f"fail_streak_{ch}", 0)
    if recovery:
        set_state(db, "recovery", None)
        set_state(db, "recovery_detail", None)
    (HOME / ".initialized").touch()
    if form_problems:       # the look-back window stays put, so a form that comes back loses nothing
        streak = int(get_state(db, "form_problem_streak", "0")) + 1
        set_state(db, "form_problem_streak", streak)
        if streak >= BLIND_AFTER_FAILURES:
            notice_once_a_day(cfg, db, "lead-forms", "A LEAD FORM CANNOT BE READ",
                              "Some new leads may NOT be alerting: " + "; ".join(form_problems) + ". Check Leads "
                              "Center in Meta Business Suite. It keeps retrying, and missed leads alert once it works.")
    else:
        set_state(db, "form_problem_streak", None)
        set_state(db, "last_success", now().isoformat())
    line = f"ok | forms {len(form_ids)} | leads found {len(leads)} | new {new} | alerted {alerted}"
    if form_problems:
        line += " | FORM PROBLEM: " + "; ".join(form_problems)
    if welcomed:
        line += f" | welcome emails sent {welcomed}"
    if bridge_sms_sent:
        line += f" | player bridge SMS sent {bridge_sms_sent}"
    if listed:
        line += f" | added to marketing list {listed}"
    if stopped:
        line += f" | unsubscribed by STOP reply {stopped}"
    if conv_alerts:
        line += f" | conversion alerts sent {conv_alerts}"
    if followed_up:
        line += f" | follow-up emails sent {followed_up}"
    if baseline:
        line += " | BASELINE run: existing leads marked seen without alerts"
    if failed:
        line += " | DELIVERY PROBLEM, will retry next check: " + "; ".join(failed)
    log_check(line)
    return 0


# ---------------------------------------------------------------- daily report and housekeeping

def by_ad(db, since_iso):
    rows = db.execute("SELECT COALESCE(NULLIF(ad_name,''),'ad not provided'), COUNT(*) FROM seen "
                      "WHERE is_test=0 AND status!='baseline' AND first_seen_at>=? GROUP BY 1 ORDER BY 2 DESC",
                      (since_iso,)).fetchall()
    total = sum(n for _, n in rows)
    return total, ", ".join(f"{ad}: {n}" for ad, n in rows) or "none"


def permission_check(cfg):
    """Returns the list of required permissions the token no longer has (empty list = all present)."""
    data = graph_get(f"{cfg['GRAPH_BASE']}/me/permissions", cfg["META_TOKEN"]).get("data", [])
    granted = {p.get("permission") for p in data if p.get("status") == "granted"}
    return [p for p in REQUIRED_PERMISSIONS if p not in granted]


def mail_dns_problems(cfg):
    """Confirms the three DNS records that keep smarter.poker mail out of spam folders are still in place.
    Returns a list of problems; an empty list means all good. Raises TransientError if it cannot check."""
    def txt(name):
        url = cfg["DOH_BASE"] + "?" + urllib.parse.urlencode({"name": name, "type": "TXT"})
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"Accept": "application/dns-json"}),
                                        timeout=20) as r:
                data = json.loads(r.read().decode())
        except Exception as e:
            raise TransientError(f"could not look up {name} ({e.__class__.__name__})")
        return [a.get("data", "").replace('" "', "").strip('"') for a in data.get("Answer", [])]

    domain = cfg["SMTP_USER"].split("@")[-1].lower()
    problems = []
    spf = [t for t in txt(domain) if t.lower().startswith("v=spf1")]
    if len(spf) != 1:
        problems.append(f"the sender-permission record (SPF) is {'missing' if not spf else 'duplicated'}")
    elif "privateemail.com" not in spf[0].lower():
        problems.append("the sender-permission record (SPF) no longer lists privateemail.com")
    dmarc = [t for t in txt("_dmarc." + domain) if t.lower().startswith("v=dmarc1")]
    if len(dmarc) != 1:
        problems.append("the anti-forgery policy record (DMARC) is missing or duplicated")
    dkim = [t for t in txt("default._domainkey." + domain) if "p=" in t]
    if not dkim or len(dkim[0].split("p=")[-1].strip('; "')) < 200:
        problems.append("the mail-signing key record (DKIM, 'default') is missing or too short")
    return problems


def backup_seen(db):
    """Daily copy of the seen list (IDs only) inside backups/, keeping the last 7."""
    folder = HOME / "backups"
    folder.mkdir(exist_ok=True)
    os.chmod(folder, 0o700)
    target = folder / f"seen-{now().astimezone(CHICAGO).strftime('%Y-%m-%d')}.db"
    dest = sqlite3.connect(target)
    with dest:
        db.backup(dest)
    dest.close()
    os.chmod(target, 0o600)
    for old in sorted(folder.glob("seen-*.db"))[:-7]:
        old.unlink()
    return target.name


def daily_report(cfg, db):
    local = now().astimezone(CHICAGO)
    today = local.strftime("%Y-%m-%d")
    if local.hour < as_int(cfg, "DAILY_REPORT_HOUR") or get_state(db, "last_daily_report") == today:
        return
    set_state(db, "last_daily_report", today)
    removed = purge_alerts(cfg)
    cutoff = (local - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    lines = [l for l in (HOME / "checks.log").read_text().splitlines() if l[:19] >= cutoff] \
        if (HOME / "checks.log").exists() else []
    ok = sum(" | ok | " in l for l in lines)
    blocked = sum(" | BLOCKED" in l for l in lines)
    d_total, d_ads = by_ad(db, (now() - timedelta(hours=24)).isoformat())
    body = [f"Watching normally. Checks in the last 24 hours: {ok} good, {blocked} blocked.",
            f"Leads in the last 24 hours: {d_total} ({d_ads})."]
    if local.weekday() == 0:
        w_total, w_ads = by_ad(db, (now() - timedelta(days=7)).isoformat())
        body.append(f"Last 7 days: {w_total} leads ({w_ads}).")
    if removed:
        body.append(f"Deleted {removed} alert records older than {cfg['PURGE_DAYS']} days.")
    delayed = sum("DELIVERY PROBLEM" in l for l in lines)
    if delayed:
        body.append(f"Delivery problems in the last 24 hours: {delayed} checks had an alert or email that "
                    f"needed a retry. See checks.log on the Mac.")
    if "sms" in channels(cfg):
        bal, cur = _twilio_balance(cfg)
        if bal is not None:
            try:
                floor = float(cfg.get("SMS_LOW_BALANCE_USD") or 10)
            except ValueError:
                floor = 10.0
            if bal < floor:
                body.append(f"WARNING: Twilio SMS balance is low (${bal:.2f} {cur}, below ${floor:.2f}). Top up Twilio so lead texts do not stop.")
            else:
                body.append(f"Twilio SMS balance: ${bal:.2f} {cur}.")
    wb = welcome_blocker(cfg)
    body.append("Welcome emails: on." if not wb else f"Welcome emails: off ({wb}).")
    try:
        missing = permission_check(cfg)
        if missing:
            body.append("WARNING: the Meta token has lost: " + ", ".join(missing)
                        + ". Leads or ad names may stop appearing. Have the token regenerated with all six.")
    except (AccessError, TransientError):
        pass
    if cfg["SMTP_PASSWORD"]:
        try:
            dns = mail_dns_problems(cfg)
            if dns:
                body.append("WARNING, EMAIL MAY GO TO SPAM: " + "; ".join(dns)
                            + ". These are DNS records for the domain (managed at Vercel). Ask Claude to restore them.")
        except TransientError:
            pass
    lb = list_blocker(cfg, db)
    if lb:
        body.append(f"Marketing list sync: off ({lb}).")
    else:
        try:
            st = db_rpc(cfg, "fn_lead_capture_stats", {})
            body.append(f"Marketing list: {st['leads']} Facebook leads saved, {st['on_list']} on the email list, "
                        f"{st['unsubscribed']} unsubscribed, {st['with_account']} have a Smarter.Poker account.")
        except (ListSyncError, KeyError, TypeError) as e:
            body.append(f"Marketing list: could not read totals ({e}).")
        waiting = db.execute("SELECT COUNT(*) FROM seen WHERE is_test=0 AND list_status IS NULL "
                             "AND status IN ('alerted','awaiting_account','baseline')").fetchone()[0]
        if waiting:
            body.append(f"Leads waiting to be added to the marketing list: {waiting}.")
        unsubs = sum("replied STOP" in l for l in lines)
        if unsubs:
            body.append(f"Unsubscribed by STOP reply in the last 24 hours: {unsubs}.")
    stuck = db.execute("SELECT COUNT(*) FROM seen WHERE is_test=0 AND status IN ('alerted','awaiting_account') AND "
                       "(welcome_status IS NULL OR welcome_status='sending' OR welcome_status LIKE 'failed%')"
                       ).fetchone()[0] if not wb else 0
    if stuck:
        body.append(f"Welcome emails not delivered: {stuck}. See 'show' on the Mac for which.")
    try:
        body.extend(_build_per_ad_scorecard_lines(cfg))
    except Exception:
        pass
    try:
        backup_seen(db)
        if (HOME / ".env").exists():
            shutil.copy(HOME / ".env", HOME / "backups" / "env.backup")
            os.chmod(HOME / "backups" / "env.backup", 0o600)
    except Exception as e:
        body.append(f"Backup of the seen list failed ({e.__class__.__name__}).")
    notice(cfg, f"daily {today}", "Lead watcher daily report", "\n".join(body),
           send_email=cfg.get("DAILY_REPORT_EMAIL", "on").lower() == "on")
    log_check(f"daily report sent | 24h leads {d_total} | old alert records deleted {removed}")


# ---------------------------------------------------------------- end-of-day lead summary email

def eod_recipient(cfg):
    """Destination for the once-a-day lead verification summary email."""
    addr = (cfg.get("EOD_SUMMARY_EMAIL_TO") or cfg.get("NOTICE_EMAIL_TO") or "").strip()
    return addr if EMAIL_SHAPE.fullmatch(addr) else None


def eod_target_date(cfg, local_dt):
    """Returns the America/Chicago calendar date due for an end-of-day summary, or None if not due/off.
    EOD_SUMMARY_HOUR=0 (default, with minute 5) summarizes the completed previous calendar day once
    00:05 Central has passed so late-night leads are never missed. Hours 1-23 summarize today once
    that local hour:minute has passed. 24 or 'off' disables the summary."""
    raw_h = (cfg.get("EOD_SUMMARY_HOUR") or "").strip().lower()
    if raw_h in ("", "off", "none", "false"):
        return None
    try:
        hour = int(raw_h)
    except ValueError:
        return None
    if hour < 0 or hour >= 24:
        return None
    minute = max(0, min(59, as_int(cfg, "EOD_SUMMARY_MINUTE")))
    if hour == 0:
        if (local_dt.hour, local_dt.minute) < (0, minute):
            return None
        return (local_dt - timedelta(days=1)).date()
    if (local_dt.hour, local_dt.minute) < (hour, minute):
        return None
    return local_dt.date()


def parse_alert_log_lead(lead_id):
    """Fallback lookup from alerts.log when Meta no longer returns a lead by ID."""
    path = HOME / "alerts.log"
    if not path.exists():
        return None
    marker = f"[lead {lead_id}]"
    for block in path.read_text().split("\n\n"):
        lines = block.splitlines()
        if not lines or not lines[0].startswith(marker):
            continue
        info = {"name": "", "phone": "", "email": "", "ad": ""}
        for line in lines[1:]:
            for prefix, key in (("Name: ", "name"), ("Phone: ", "phone"), ("Email: ", "email"), ("Ad: ", "ad")):
                if line.startswith(prefix):
                    val = line[len(prefix):].strip()
                    if key == "phone":
                        val = re.sub(r"\s+\[[^\]]+\]\s*$", "", val).strip()
                    if not val.startswith("(no "):
                        info[key] = val
        return info
    return None


def _welcome_label(welcome_status, wb):
    s = welcome_status or ""
    if s.startswith("sent "):
        return "Sent"
    if "same person" in s:
        return "Skipped (repeat)"
    if "has_account" in s:
        return "Skipped (has account)"
    if "already_sent" in s:
        return "Skipped (already sent)"
    if "suppressed" in s:
        return "Skipped (suppressed)"
    if s.startswith("skipped"):
        return "Skipped"
    if s.startswith("failed"):
        return "Failed"
    if s == "sending":
        return "Sending"
    return "Off" if wb else "Pending"


def _list_label(list_status):
    return {
        "added": "Added",
        "already_on_list": "On list",
        "unsubscribed": "Unsubscribed",
        "no_email": "No email",
    }.get(list_status or "", "Failed" if (list_status or "").startswith("failed") else "Pending")


def fetch_ad_spend(cfg, ad_ids, since_date, until_date=None):
    """Read-only Meta Insights query for ad spend over [since_date, until_date].
    Returns {ad_id: {'ad_name': str, 'spend': float, 'impressions': int, 'clicks': int}}."""
    if cfg.get("EOD_INCLUDE_AD_SPEND", "on").lower() != "on":
        return {}
    if not ad_ids or token_problem(cfg["META_TOKEN"]):
        return {}
    until_date = until_date or since_date
    tr = json.dumps({"since": since_date.isoformat(), "until": until_date.isoformat()})
    out = {}
    for aid in sorted({str(a) for a in ad_ids if a}):
        try:
            r = graph_get(f"{cfg['GRAPH_BASE']}/{aid}/insights", cfg["META_TOKEN"],
                          {"fields": "ad_id,ad_name,spend,impressions,clicks", "time_range": tr})
            rows = r.get("data") or []
            if rows:
                row = rows[0]
                out[aid] = {
                    "ad_name": row.get("ad_name") or "",
                    "spend": float(row.get("spend") or 0.0),
                    "impressions": int(row.get("impressions") or 0),
                    "clicks": int(row.get("clicks") or 0),
                }
        except (AccessError, TransientError, ValueError, TypeError):
            continue
    return out


def fetch_day_conversion_status(cfg, db, lead_ids):
    """Read-only Supabase lookup for live account & VIP conversion status of lead_ids (batched in chunks of 400)."""
    if not lead_ids or list_blocker(cfg, db):
        return {}
    ids = list(dict.fromkeys(str(i) for i in lead_ids if i))
    merged = {}
    for start in range(0, len(ids), 400):
        chunk = ids[start:start + 400]
        try:
            res = db_rpc(cfg, "fn_lead_capture_day_status", {"p_lead_ids": chunk})
            if isinstance(res, dict):
                merged.update(res)
        except ListSyncError:
            break
    return merged


def _fmt_money(v):
    return f"${v:,.2f}" if v is not None else "—"


def _eod_csv_bytes(items, target_date):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Date", "Time (CST/CDT)", "Lead ID", "Name", "Phone", "Email", "Ad",
                "Alert Status", "Welcome Email", "Marketing List", "Signed Up", "Username",
                "VIP", "CAPI Synced", "Flags / Notes"])
    for x in items:
        notes = []
        if x["dup_of"]:
            notes.append("repeat email")
        if x["flags"]:
            notes.append("; ".join(x["flags"]))
        w.writerow([
            target_date.isoformat(), x["time_str"], x["lead_id"], x["name"], x["phone"],
            x["email"], x["ad"], x["alert_label"], x["welcome_label"], x["list_label"],
            "Yes" if x["signed_up"] else "No", x["username"] or "",
            "Yes" if x["is_vip"] else "No", "Yes" if x["capi_synced"] else "No",
            " | ".join(notes),
        ])
    return buf.getvalue().encode("utf-8")


def _eod_health_lines(cfg, db):
    """Compact consolidated watcher health lines for the bottom of the End-of-Day email."""
    local = now().astimezone(CHICAGO)
    cutoff = (local - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    lines = [l for l in (HOME / "checks.log").read_text().splitlines() if l[:19] >= cutoff] \
        if (HOME / "checks.log").exists() else []
    ok = sum(" | ok | " in l for l in lines)
    blocked = sum(" | BLOCKED" in l for l in lines)
    unsubs = sum("replied STOP" in l for l in lines)
    bounces = sum("suppressed bounced email" in l for l in lines)
    fups = sum("follow-up email (" in l and "sent for lead" in l for l in lines)
    out = [f"Watcher checks (24h): {ok} ok, {blocked} blocked."]
    if "sms" in channels(cfg):
        bal, cur = _twilio_balance(cfg)
        if bal is not None:
            try:
                floor = float(cfg.get("SMS_LOW_BALANCE_USD") or 10)
            except ValueError:
                floor = 10.0
            if bal < floor:
                out.append(f"WARNING — Twilio SMS balance is low (${bal:.2f} {cur}, below ${floor:.2f}).")
            else:
                out.append(f"Twilio SMS balance: ${bal:.2f} {cur}.")
    if unsubs or bounces or fups:
        out.append(f"Inbox & follow-ups (24h): {unsubs} STOP opt-outs, {bounces} bounces suppressed, {fups} follow-ups sent.")
    if not token_problem(cfg["META_TOKEN"]):
        try:
            missing = permission_check(cfg)
            out.append("Meta token permissions: all 6 active." if not missing
                       else "WARNING — Meta token missing: " + ", ".join(missing))
        except (AccessError, TransientError):
            pass
    if cfg["SMTP_PASSWORD"] and cfg.get("SMTP_INSECURE_TEST") != "yes":
        try:
            dns = mail_dns_problems(cfg)
            out.append("Email auth DNS (SPF/DKIM/DMARC): all healthy." if not dns
                       else "WARNING — DNS issue: " + "; ".join(dns))
        except TransientError:
            pass
    if not list_blocker(cfg, db):
        try:
            st = db_rpc(cfg, "fn_lead_capture_stats", {})
            if isinstance(st, dict) and "leads" in st:
                out.append(
                    f"Cumulative marketing list: {st['leads']} FB leads saved, {st['on_list']} active, "
                    f"{st['unsubscribed']} unsubscribed, {st['with_account']} with Smarter.Poker account."
                )
        except (ListSyncError, KeyError, TypeError):
            pass
    try:
        req = urllib.request.Request(
            "https://smarter.poker/api/health/signup",
            headers={"User-Agent": "SmarterPokerLeadWatcher/7.5"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            hdata = json.loads(resp.read().decode("utf-8", "replace"))
        ap = hdata.get("adOfferAutoPayout") if isinstance(hdata, dict) else None
        if isinstance(ap, dict) and ap.get("available"):
            wchips = ap.get("promoWalletChips")
            paid24 = ap.get("paidLast24h", 0)
            pend24 = ap.get("pendingPhoneVerify24h", ap.get("pendingLast24h", 0))
            if wchips is not None:
                prefix = "WARNING — Midway promo wallet low" if ap.get("walletLowWarning") or wchips < 10000 else "Midway promo wallet"
                out.append(f"{prefix}: {wchips:,} chips | 24h auto-payouts: {paid24} paid, {pend24} waiting phone verify.")
    except Exception:
        pass
    return out


def _weekly_rollup(cfg, db, end_date, by_id=None):
    """Computes a 7-day vs. prior-7-day executive summary for Sunday EOD emails."""
    cur_start = datetime(end_date.year, end_date.month, end_date.day, 0, 0, 0, tzinfo=CHICAGO) - timedelta(days=6)
    cur_end = datetime(end_date.year, end_date.month, end_date.day, 0, 0, 0, tzinfo=CHICAGO) + timedelta(days=1)
    prev_start = cur_start - timedelta(days=7)
    rows = db.execute(
        "SELECT lead_id, submitted_at, ad_name, ad_id FROM seen WHERE is_test=0 AND status!='baseline' ORDER BY submitted_at ASC"
    ).fetchall()
    cur_rows, prev_rows = [], []
    for lid, sub, ad, ad_id in rows:
        dt = parse_time(sub).astimezone(CHICAGO)
        if cur_start <= dt < cur_end:
            cur_rows.append((lid, ad or "not provided by Meta", ad_id or ""))
        elif prev_start <= dt < cur_start:
            prev_rows.append((lid, ad or "not provided by Meta", ad_id or ""))
    conv = fetch_day_conversion_status(cfg, db, [r[0] for r in cur_rows + prev_rows])
    cur_leads = len(cur_rows)
    prev_leads = len(prev_rows)
    cur_signups = sum(1 for lid, _, _ in cur_rows if conv.get(lid, {}).get("signed_up"))
    prev_signups = sum(1 for lid, _, _ in prev_rows if conv.get(lid, {}).get("signed_up"))
    cur_vip = sum(1 for lid, _, _ in cur_rows if conv.get(lid, {}).get("is_vip"))
    ad_ids = {
        (ad_id or (by_id[lid].get("ad_id") if by_id and lid in by_id else "") or "")
        for lid, _, ad_id in cur_rows
    }
    ad_ids.discard("")
    spend_map = fetch_ad_spend(cfg, ad_ids, cur_start.date(), end_date)
    cur_spend = sum(v["spend"] for v in spend_map.values()) if spend_map else None
    ad_stats = {}
    for lid, ad, _ in cur_rows:
        st = ad_stats.setdefault(ad, {"leads": 0, "signups": 0})
        st["leads"] += 1
        if conv.get(lid, {}).get("signed_up"):
            st["signups"] += 1
    top_ads = sorted(ad_stats.items(), key=lambda kv: (-kv[1]["signups"], -kv[1]["leads"], kv[0]))[:5]
    return {
        "range_label": f"{cur_start.strftime('%b %-d')} – {end_date.strftime('%b %-d, %Y')}",
        "cur_leads": cur_leads,
        "prev_leads": prev_leads,
        "cur_signups": cur_signups,
        "prev_signups": prev_signups,
        "cur_conv_pct": round((cur_signups / cur_leads) * 100, 1) if cur_leads else 0.0,
        "prev_conv_pct": round((prev_signups / prev_leads) * 100, 1) if prev_leads else 0.0,
        "cur_vip": cur_vip,
        "cur_spend": cur_spend,
        "cur_cpl": (cur_spend / cur_leads) if (cur_spend is not None and cur_leads) else None,
        "cur_cps": (cur_spend / cur_signups) if (cur_spend is not None and cur_signups) else None,
        "top_ads": top_ads,
    }


def eod_day_leads(cfg, db, target_date, token=None, by_id=None):
    """Collects every real lead submitted on target_date (America/Chicago) for verification."""
    day_start = datetime(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=CHICAGO)
    day_end = day_start + timedelta(days=1)
    rows = db.execute(
        "SELECT lead_id, submitted_at, status, delivered, ad_name, dup_of, welcome_status, list_status "
        "FROM seen WHERE is_test=0 AND status!='baseline' ORDER BY submitted_at ASC"
    ).fetchall()
    by_id = by_id or {}
    wb = welcome_blocker(cfg)
    matched_rows = []
    for row in rows:
        sub_dt = parse_time(row[1]).astimezone(CHICAGO)
        if day_start <= sub_dt < day_end:
            matched_rows.append((row, sub_dt))
    conv_map = fetch_day_conversion_status(cfg, db, [r[0][0] for r in matched_rows])
    items = []
    for (lead_id, submitted_at, status, delivered_json, ad_name, dup_of, welcome_status, list_status), sub_dt in matched_rows:
        lead = by_id.get(lead_id)
        if lead is None and token:
            try:
                lead = graph_get(f"{cfg['GRAPH_BASE']}/{lead_id}", token, {"fields": LEAD_FIELDS})
            except (AccessError, TransientError):
                lead = None
        if lead is not None:
            f = lead_fields(lead)
            ad = lead.get("ad_name") or ad_name or "not provided by Meta"
            ad_id = lead.get("ad_id") or ""
            flags = lead_flags(lead)
        else:
            logged = parse_alert_log_lead(lead_id)
            if logged:
                f = {"name": logged["name"], "phone": logged["phone"], "email": logged["email"]}
                ad = logged["ad"] or ad_name or "not provided by Meta"
            else:
                f = {"name": "(details unavailable)", "phone": "", "email": ""}
                ad = ad_name or "not provided by Meta"
            ad_id = ""
            flags = []
        delivered = json.loads(delivered_json or "[]")
        texted = ("sms" in delivered) or ("imessage" in delivered)
        cv = conv_map.get(lead_id) or {}
        items.append({
            "lead_id": lead_id,
            "submitted_dt": sub_dt,
            "time_str": sub_dt.strftime("%-I:%M %p %Z"),
            "name": f["name"] or "(no name given)",
            "phone": f["phone"] or "(no phone given)",
            "email": f["email"] or "(no email given)",
            "ad": ad,
            "ad_id": ad_id,
            "status": status,
            "delivered": delivered,
            "texted": texted,
            "alert_label": "Texted" if texted else ("Alerted" if status == "alerted" else "Pending"),
            "welcome_label": _welcome_label(welcome_status, wb),
            "list_label": _list_label(list_status),
            "dup_of": dup_of,
            "flags": flags,
            "signed_up": bool(cv.get("signed_up")),
            "username": cv.get("username") or "",
            "is_vip": bool(cv.get("is_vip")),
            "bounced": bool(cv.get("bounced")),
            "capi_synced": bool(cv.get("capi_synced")),
        })
    return items


def build_eod_summary(cfg, db, target_date, token=None, by_id=None, to_addr=None, preview=False, include_weekly=None):
    """Builds the once-a-day End-of-Day Lead Verification Summary email (plain + HTML + CSV)."""
    items = eod_day_leads(cfg, db, target_date, token=token, by_id=by_id)
    count = len(items)
    day_short = datetime(target_date.year, target_date.month, target_date.day, tzinfo=CHICAGO).strftime("%a %b %-d, %Y")
    day_long = datetime(target_date.year, target_date.month, target_date.day, tzinfo=CHICAGO).strftime("%A, %B %-d, %Y")
    tz_abbr = datetime(target_date.year, target_date.month, target_date.day, 12, 0, tzinfo=CHICAGO).strftime("%Z")
    texted_count = sum(1 for x in items if x["texted"])
    alerted_count = sum(1 for x in items if x["status"] == "alerted")
    welcome_count = sum(1 for x in items if x["welcome_label"] == "Sent")
    list_count = sum(1 for x in items if x["list_label"] in ("Added", "On list"))
    repeat_count = sum(1 for x in items if x["dup_of"])
    signed_up_count = sum(1 for x in items if x["signed_up"])
    vip_count = sum(1 for x in items if x["is_vip"])
    conv_pct = round((signed_up_count / count) * 100, 1) if count else 0.0

    # Read-only Meta ad spend for the day
    ad_id_to_name = {x["ad_id"]: x["ad"] for x in items if x["ad_id"]}
    spend_by_id = fetch_ad_spend(cfg, list(ad_id_to_name.keys()), target_date)
    spend_by_ad = {}
    for aid, sinfo in spend_by_id.items():
        aname = ad_id_to_name.get(aid) or sinfo.get("ad_name") or aid
        spend_by_ad[aname] = spend_by_ad.get(aname, 0.0) + sinfo["spend"]
    total_spend = sum(spend_by_ad.values()) if spend_by_id else None
    overall_cpl = (total_spend / count) if (total_spend is not None and count) else None
    overall_cps = (total_spend / signed_up_count) if (total_spend is not None and signed_up_count) else None

    # Meta vs. Watcher vs. DB reconciliation
    reconcile_issues = []
    if by_id:
        day_start = datetime(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=CHICAGO)
        day_end = day_start + timedelta(days=1)
        excluded_ids = {
            r[0] for r in db.execute("SELECT lead_id FROM seen WHERE is_test=1 OR status='baseline'").fetchall()
        }
        meta_day_ids = {
            lid for lid, l in by_id.items()
            if lid not in excluded_ids and not looks_like_test(l)
            and day_start <= parse_time(l["created_time"]).astimezone(CHICAGO) < day_end
        }
        seen_day_ids = {x["lead_id"] for x in items}
        missing_from_seen = meta_day_ids - seen_day_ids
        if missing_from_seen:
            reconcile_issues.append(f"{len(missing_from_seen)} Meta lead(s) not yet in watcher seen list")
    elif count > 0:
        reconcile_issues.append("Meta live check unavailable — showing local watcher + DB records")
    awaiting_acct_count = sum(1 for x in items if x["status"] == "awaiting_account")
    unalerted = sum(1 for x in items if x["status"] not in ("alerted", "awaiting_account"))
    if unalerted:
        reconcile_issues.append(f"{unalerted} lead(s) still pending alert delivery")
    bridge_sent_ids = {
        r[0] for r in db.execute(
            "SELECT lead_id FROM seen WHERE is_test=0 AND bridge_sms_status LIKE 'sent %'"
        ).fetchall()
    }
    bridge_sent_today = sum(1 for x in items if x["lead_id"] in bridge_sent_ids)
    bridge_converted_today = sum(1 for x in items if x["lead_id"] in bridge_sent_ids and x["signed_up"])
    if not list_blocker(cfg, db):
        unsynced = sum(1 for x in items if x["list_label"] in ("Pending", "Failed"))
        if unsynced:
            reconcile_issues.append(f"{unsynced} lead(s) pending marketing-list sync")

    # Per-Ad quality & ROI scorecard
    ad_stats = {}
    for x in items:
        st = ad_stats.setdefault(x["ad"], {"leads": 0, "flagged": 0, "dups": 0, "signups": 0, "vip": 0})
        st["leads"] += 1
        if x["flags"]:
            st["flagged"] += 1
        if x["dup_of"]:
            st["dups"] += 1
        if x["signed_up"]:
            st["signups"] += 1
        if x["is_vip"]:
            st["vip"] += 1
    ad_rows = []
    for ad, st in sorted(ad_stats.items(), key=lambda kv: (-kv[1]["leads"], kv[0])):
        valid_pct = round(((st["leads"] - st["flagged"]) / st["leads"]) * 100, 0) if st["leads"] else 100
        ad_conv = round((st["signups"] / st["leads"]) * 100, 1) if st["leads"] else 0.0
        sp = spend_by_ad.get(ad) if spend_by_id else None
        ad_rows.append({
            "ad": ad, "leads": st["leads"], "valid_pct": int(valid_pct),
            "flagged": st["flagged"], "dups": st["dups"], "signups": st["signups"],
            "conv_pct": ad_conv, "vip": st["vip"], "spend": sp,
            "cpl": (sp / st["leads"]) if (sp is not None and st["leads"]) else None,
            "cps": (sp / st["signups"]) if (sp is not None and st["signups"]) else None,
        })

    # Sunday weekly executive rollup (or explicit --weekly)
    want_weekly = (target_date.weekday() == 6) if include_weekly is None else bool(include_weekly)
    weekly = _weekly_rollup(cfg, db, target_date, by_id=by_id) if want_weekly else None
    health_lines = _eod_health_lines(cfg, db)

    recipient = to_addr or eod_recipient(cfg) or ""
    lead_word = "Lead" if count == 1 else "Leads"
    subject = f"Smarter.Poker End-of-Day Lead Summary — {day_short} ({count} {lead_word})" + (" [Preview]" if preview else "")

    # Plain-text body
    text_via = "SMS" if "sms" in channels(cfg) else "iMessage"
    text_to = (cfg.get("SMS_TO") or cfg.get("IMESSAGE_TO") or "").strip()
    plain_lines = [
        "SMARTER.POKER END-OF-DAY LEAD SUMMARY",
        f"Date: {day_long} (12:00 AM – 11:59 PM {tz_abbr})",
        "Reconciliation: " + ("100% RECONCILED (Meta / Watcher / DB match)" if not reconcile_issues
                              else "ATTENTION — " + "; ".join(reconcile_issues)),
        "",
        f"Total Real Leads: {count}" + (f" ({repeat_count} repeat)" if repeat_count else ""),
        f"Signed Up (Accounts): {signed_up_count} / {count} ({conv_pct}%)" + (f" | VIP: {vip_count}" if vip_count else ""),
        f"Texted ({text_via}): {texted_count} / {count}" + (f" (Alerted: {alerted_count} / {count})" if texted_count != alerted_count else ""),
        f"Welcome Emails Sent: {welcome_count} / {count}",
        f"Marketing List Synced: {list_count} / {count}",
    ] + ([f"Awaiting Account Creation: {awaiting_acct_count} (held from owner SMS; guided via bridge SMS/email)"] if awaiting_acct_count else []) + ([f"Player Bridge SMS: {bridge_sent_today} sent | {bridge_converted_today} converted to account"] if bridge_sent_today else [])
    if total_spend is not None:
        plain_lines.append(f"Ad Spend: {_fmt_money(total_spend)} | CPL: {_fmt_money(overall_cpl)} | Cost/Signup: {_fmt_money(overall_cps)}")
    if ad_rows:
        plain_lines.append("")
        plain_lines.append("Per-Ad Quality & ROI Scorecard:")
        for r in ad_rows:
            waste = (r["spend"] is not None and r["spend"] >= 25.0 and r["signups"] == 0) or (r["cps"] is not None and r["cps"] >= 30.0)
            w_tag = " [WASTE GUARD: review/pause]" if waste else ""
            sp_part = f" | Spend: {_fmt_money(r['spend'])} | CPL: {_fmt_money(r['cpl'])} | CPS: {_fmt_money(r['cps'])}" if r["spend"] is not None else ""
            plain_lines.append(
                f"  - {r['ad']}: {r['leads']} leads | Valid {r['valid_pct']}% | Signups: {r['signups']} ({r['conv_pct']}%){sp_part}{w_tag}"
            )
    plain_lines.append("")
    if not items:
        plain_lines.append(f"No new Facebook leads were submitted on {day_long}.")
    else:
        plain_lines.append("All Leads For Verification:")
        for idx, x in enumerate(items, 1):
            notes = []
            if x["dup_of"]:
                notes.append("repeat email")
            if x["flags"]:
                notes.append("check: " + "; ".join(x["flags"]))
            note_part = f" | Note: {'; '.join(notes)}" if notes else ""
            acct_part = f"Signed Up (@{x['username'] or 'player'}{', VIP' if x['is_vip'] else ''})" if x["signed_up"] else "Not yet"
            plain_lines.append(
                f"  {idx}. {x['time_str']} | {x['name']} | {x['phone']} | {x['email']} | "
                f"Ad: {x['ad']} | Account: {acct_part} | Alert: {x['alert_label']} | Welcome: {x['welcome_label']} | "
                f"List: {x['list_label']}{note_part} | ID: {x['lead_id']}"
            )
    if weekly:
        plain_lines.extend([
            "",
            f"WEEKLY EXECUTIVE ROLLUP ({weekly['range_label']} vs Prior 7 Days):",
            f"  Leads: {weekly['cur_leads']} (prior 7d: {weekly['prev_leads']})",
            f"  Signups: {weekly['cur_signups']} ({weekly['cur_conv_pct']}%) vs prior 7d: {weekly['prev_signups']} ({weekly['prev_conv_pct']}%) | VIP: {weekly['cur_vip']}",
        ])
        if weekly["cur_spend"] is not None:
            plain_lines.append(f"  7-Day Spend: {_fmt_money(weekly['cur_spend'])} | CPL: {_fmt_money(weekly['cur_cpl'])} | CPS: {_fmt_money(weekly['cur_cps'])}")
    plain_lines.extend(["", "Watcher Health:"] + [f"  - {h}" for h in health_lines])
    plain_lines.extend([
        "",
        "For verification only — CSV attached. Individual leads are alerted in real time by text"
        + (f" ({text_to})." if text_to else "."),
    ])

    # HTML body
    F = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;"
    recon_bg = "#064e3b" if not reconcile_issues else "#7f1d1d"
    recon_border = "#10b981" if not reconcile_issues else "#ef4444"
    recon_text = "100% Reconciled — Meta, Watcher, and Database Match" if not reconcile_issues else "Attention: " + "; ".join(reconcile_issues)

    ad_table_rows = "".join(
        f'<tr>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#e2e8f0;font-size:12px;">{html_escape(r["ad"])}'
        + (' <span style="background:#7f1d1d;color:#fecaca;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;">WASTE GUARD</span>'
           if ((r["spend"] is not None and r["spend"] >= 25.0 and r["signups"] == 0) or (r["cps"] is not None and r["cps"] >= 30.0)) else '')
        + f'</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#fff;font-size:12px;font-weight:600;">{r["leads"]}</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:12px;">{r["valid_pct"]}%</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#4ade80;font-size:12px;font-weight:600;">{r["signups"]} ({r["conv_pct"]}%)</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#fbbf24;font-size:12px;">{r["vip"]}</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:12px;">{html_escape(_fmt_money(r["spend"]))}</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:12px;">{html_escape(_fmt_money(r["cpl"]))}</td>'
        f'<td style="padding:7px 8px;border-bottom:1px solid #1e293b;color:#7fe3f5;font-size:12px;">{html_escape(_fmt_money(r["cps"]))}</td>'
        f'</tr>'
        for r in ad_rows
    ) or '<tr><td colspan="8" style="padding:10px 8px;color:#94a3b8;font-size:12px;">No ad activity</td></tr>'

    if not items:
        rows_html = (
            '<tr><td colspan="8" style="padding:20px 12px;text-align:center;color:#94a3b8;font-size:14px;">'
            f'No new Facebook leads were submitted on {html_escape(day_long)}.</td></tr>'
        )
    else:
        row_parts = []
        for idx, x in enumerate(items, 1):
            bg = "#0f172a" if idx % 2 else "#131c2e"
            notes = []
            if x["dup_of"]:
                notes.append("Repeat email")
            if x["flags"]:
                notes.append("Check: " + "; ".join(x["flags"]))
            if x["bounced"]:
                notes.append("Bounced")
            note_html = (
                f'<div style="font-size:11px;color:#fbbf24;margin-top:2px;">{html_escape(" | ".join(notes))}</div>'
                if notes else ""
            )
            phone_digits = re.sub(r"[^\d+]", "", x["phone"])
            if phone_digits and not x["phone"].startswith("(no "):
                phone_html = (
                    f'<a href="tel:{html_escape(phone_digits)}" style="color:#7fe3f5;text-decoration:none;">{html_escape(x["phone"])}</a>'
                    f' <a href="sms:{html_escape(phone_digits)}" style="color:#94a3b8;font-size:10px;text-decoration:none;border:1px solid #334155;border-radius:4px;padding:1px 4px;">SMS</a>'
                )
            else:
                phone_html = html_escape(x["phone"])
            email_html = (
                f'<a href="mailto:{html_escape(x["email"])}" style="color:#e2e8f0;text-decoration:none;">{html_escape(x["email"])}</a>'
                if EMAIL_SHAPE.fullmatch(x["email"]) else html_escape(x["email"])
            )
            if x["signed_up"]:
                vip_pill = ' <span style="background:#854d0e;color:#fef08a;padding:1px 5px;border-radius:4px;font-size:10px;">VIP</span>' if x["is_vip"] else ""
                acct_html = (
                    f'<span style="background:#166534;color:#fff;padding:2px 6px;border-radius:4px;font-size:11px;">Joined</span>{vip_pill}'
                    f'<div style="color:#94a3b8;font-size:11px;margin-top:2px;">@{html_escape(x["username"] or "player")}</div>'
                )
            else:
                acct_html = '<span style="color:#64748b;font-size:11px;">Pending</span>'
            status_html = (
                f"{html_escape(x['alert_label'])} &middot; "
                f"Welcome: {html_escape(x['welcome_label'])} &middot; "
                f"List: {html_escape(x['list_label'])}"
            )
            row_parts.append(
                f'<tr style="background:{bg};">'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;color:#94a3b8;font-size:12px;">{idx}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;color:#e2e8f0;font-size:12px;white-space:nowrap;">{html_escape(x["time_str"])}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;color:#ffffff;font-size:13px;font-weight:600;">{html_escape(x["name"])}{note_html}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;font-size:12px;white-space:nowrap;">{phone_html}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;font-size:12px;">{email_html}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;color:#cbd5e1;font-size:12px;">{html_escape(x["ad"])}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;">{acct_html}</td>'
                f'<td style="padding:10px 8px;border-bottom:1px solid #1e293b;color:#94a3b8;font-size:11px;">'
                f'{status_html}<div style="color:#64748b;margin-top:2px;">ID {html_escape(x["lead_id"])}</div></td>'
                f'</tr>'
            )
        rows_html = "".join(row_parts)

    def stat_box(label, value, color="#ffffff"):
        return (
            f'<td width="20%" align="center" style="padding:5px;">'
            f'<div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 4px;">'
            f'<div style="font-size:19px;font-weight:700;color:{color};{F}">{html_escape(str(value))}</div>'
            f'<div style="font-size:10px;color:#7fe3f5;letter-spacing:0.4px;margin-top:3px;{F}">{html_escape(label)}</div>'
            f'</div></td>'
        )

    weekly_html = ""
    if weekly:
        w_spend = f" &middot; Spend: {html_escape(_fmt_money(weekly['cur_spend']))} (CPL {html_escape(_fmt_money(weekly['cur_cpl']))}, CPS {html_escape(_fmt_money(weekly['cur_cps']))})" if weekly["cur_spend"] is not None else ""
        weekly_html = (
            f'<tr><td style="padding:0 24px 14px;">'
            f'<div style="background:#0f172a;border:1px solid #1e3a5f;border-radius:10px;padding:12px 14px;">'
            f'<div style="font-size:11px;letter-spacing:1px;color:#7fe3f5;text-transform:uppercase;font-weight:700;margin-bottom:6px;">Weekly Executive Rollup ({html_escape(weekly["range_label"])})</div>'
            f'<div style="font-size:13px;color:#e2e8f0;">Leads: <strong>{weekly["cur_leads"]}</strong> (prior 7d: {weekly["prev_leads"]}) &middot; '
            f'Signups: <strong style="color:#4ade80;">{weekly["cur_signups"]} ({weekly["cur_conv_pct"]}%)</strong> (prior 7d: {weekly["prev_signups"]}, {weekly["prev_conv_pct"]}%) &middot; '
            f'VIP: <strong style="color:#fbbf24;">{weekly["cur_vip"]}</strong>{w_spend}</div>'
            f'</div></td></tr>'
        )

    health_html = "".join(f'<div style="font-size:11px;color:#94a3b8;padding:1px 0;">&bull; {html_escape(h)}</div>' for h in health_lines)
    imsg_note = f" ({html_escape(text_to)})" if text_to else ""
    spend_stat = _fmt_money(total_spend) if total_spend is not None else "—"
    html = f"""<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#06080c;{F}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#06080c;">
<tr><td align="center" style="padding:20px 10px;">
<table role="presentation" width="840" cellpadding="0" cellspacing="0" style="max-width:840px;width:100%;background:#0b1120;border:1px solid #1e293b;border-radius:14px;">
<tr><td style="height:4px;background:#22c7e6;border-radius:14px 14px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:22px 24px 10px;">
  <div style="font-size:11px;letter-spacing:2px;color:#7fe3f5;text-transform:uppercase;font-weight:700;">Smarter.Poker Lead Verification</div>
  <div style="font-size:22px;font-weight:700;color:#ffffff;margin-top:4px;">End-of-Day Lead Summary</div>
  <div style="font-size:13px;color:#94a3b8;margin-top:4px;">{html_escape(day_long)} (12:00 AM &ndash; 11:59 PM {html_escape(tz_abbr)})</div>
  <div style="margin-top:10px;padding:8px 12px;background:{recon_bg};border:1px solid {recon_border};border-radius:8px;color:#ffffff;font-size:12px;font-weight:600;">{html_escape(recon_text)}</div>
</td></tr>
<tr><td style="padding:6px 18px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;"><tr>
    {stat_box("Total Leads", count)}
    {stat_box("Signed Up", f"{signed_up_count} ({conv_pct}%)", "#4ade80")}
    {stat_box("Texted", f"{texted_count}/{count}")}
    {stat_box("Welcome Sent", f"{welcome_count}/{count}")}
    {stat_box("Ad Spend", spend_stat, "#fbbf24")}
  </tr></table>
</td></tr>
<tr><td style="padding:0 24px 14px;">
  <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:12px 14px;">
    <div style="font-size:11px;letter-spacing:1px;color:#7fe3f5;text-transform:uppercase;font-weight:700;margin-bottom:8px;">Per-Ad Quality &amp; ROI Scorecard</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <thead><tr style="text-align:left;color:#94a3b8;font-size:10px;text-transform:uppercase;">
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">Ad</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">Leads</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">Valid</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">Signups</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">VIP</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">Spend</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">CPL</th>
        <th style="padding:4px 8px;border-bottom:1px solid #1e293b;">CPS</th>
      </tr></thead>
      <tbody>{ad_table_rows}</tbody>
    </table>
  </div>
</td></tr>
{weekly_html}
<tr><td style="padding:0 24px 18px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #1e293b;border-radius:10px;border-collapse:collapse;">
    <thead>
      <tr style="background:#162033;text-align:left;">
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">#</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Time</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Name</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Phone</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Email</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Ad</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Account</th>
        <th style="padding:10px 8px;color:#7fe3f5;font-size:11px;text-transform:uppercase;border-bottom:1px solid #1e293b;">Verification</th>
      </tr>
    </thead>
    <tbody>{rows_html}</tbody>
  </table>
</td></tr>
<tr><td style="padding:0 24px 14px;">
  <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:10px 14px;">
    <div style="font-size:10px;letter-spacing:1px;color:#94a3b8;text-transform:uppercase;font-weight:700;margin-bottom:4px;">Watcher Health</div>
    {health_html}
  </div>
</td></tr>
<tr><td style="padding:14px 24px 20px;border-top:1px solid #1e293b;font-size:12px;color:#64748b;">
  For verification only (CSV attached). Individual leads are texted in real time{imsg_note}; manage &amp; filter all leads anytime at <a href="https://smarter.poker/admin/leads" style="color:#7fe3f5;text-decoration:none;">smarter.poker/admin/leads</a>.
</td></tr>
</table>
</td></tr></table></body></html>"""

    msg = EmailMessage()
    msg["From"] = formataddr(("Smarter.Poker Lead Watcher", cfg["SMTP_USER"]))
    msg["To"] = recipient
    msg["Reply-To"] = cfg["SMTP_USER"]
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain="smarter.poker")
    msg.set_content("\n".join(plain_lines) + "\n")
    msg.add_alternative(html, subtype="html")
    msg.add_attachment(
        _eod_csv_bytes(items, target_date),
        maintype="text",
        subtype="csv",
        filename=f"smarter-poker-leads-{target_date.isoformat()}.csv",
    )
    return msg, count


def eod_summary(cfg, db, token=None, by_id=None):
    """Sends one end-of-day verification email summarizing all real leads for the day.
    Email-only (never texts). Retries on SMTP failure until delivered once per calendar day.
    Returns True when sent, None when not due/disabled/already sent, False on failure."""
    to_addr = eod_recipient(cfg)
    if not (to_addr and cfg["SMTP_PASSWORD"]):
        return None
    target_date = eod_target_date(cfg, now().astimezone(CHICAGO))
    if target_date is None:
        return None
    target_str = target_date.strftime("%Y-%m-%d")
    if get_state(db, "last_eod_summary") == target_str:
        return None
    try:
        msg, count = build_eod_summary(cfg, db, target_date, token=token, by_id=by_id, to_addr=to_addr)
        smtp_send(cfg, msg)
    except Exception as e:
        why = f"{e.__class__.__name__}: {str(e)[:120]}"
        log_check(f"end-of-day lead summary for {target_str} FAILED: {why}")
        notice_once_a_day(cfg, db, "eod-summary-failing", "END-OF-DAY LEAD SUMMARY EMAIL FAILED",
                          f"Could not email the end-of-day lead summary for {target_str} to {to_addr} ({why}). "
                          f"It will keep retrying automatically. Real-time text alerts are not affected.")
        return False
    set_state(db, "last_eod_summary", target_str)
    set_state(db, "daily_notice_eod-summary-failing", None)
    log_check(f"end-of-day lead summary sent to {to_addr} for {target_str} | leads {count}")
    return True


# ---------------------------------------------------------------- self-test

def selftest(cfg, db, reason="asked"):
    """Creates one fake test lead, proves it alerts exactly once, removes it. Returns True on pass."""
    steps, passed, lead_id = [], False, None
    started = time.time()

    def finish(ok, why):
        text = "\n".join([f"SELF-TEST {'PASSED' if ok else 'FAILED'} at {chicago(now())} ({reason})", why, ""]
                         + [f"  {s}" for s in steps]) + "\n"
        (HOME / "selftest_result.txt").write_text(text)
        set_state(db, "last_selftest", now().isoformat())
        set_state(db, "last_selftest_result", "passed" if ok else "failed")
        log_check(f"self-test {'PASSED' if ok else 'FAILED'}: {why}")
        notice(cfg, now().strftime("selftest %Y-%m-%d %H:%M:%S"),
               "Lead watcher self-test " + ("PASSED" if ok else "FAILED"), why)
        return ok

    problem = token_problem(cfg["META_TOKEN"])
    if problem:
        return finish(False, problem)
    try:
        token = page_token(cfg)
        for old in fetch_test_leads(cfg, token):
            graph_test_lead_write("DELETE", cfg, token, lead_id=old["id"])
            steps.append(f"removed an older test lead ({old['id']}); Meta allows one per form")
        made = graph_test_lead_write("POST", cfg, token, params={
            "field_data": json.dumps([{"name": "full_name", "values": ["Test Player FAKE"]},
                                      {"name": "email", "values": ["fake.test.player@example.com"]},
                                      {"name": "phone_number", "values": ["+15555550100"]}]),
            "custom_disclaimer_responses": "[]"})
        lead_id = str(made.get("id") or "")
        if not lead_id:
            return finish(False, f"Meta did not create the test lead (answer: {str(made)[:200]})")
        steps.append(f"created fake test lead {lead_id}")
        row = None
        for attempt in range(1, 7):
            time.sleep(as_int(cfg, "SELFTEST_WAIT"))
            run_check(cfg, db, force_test_leads=True)
            row = db.execute("SELECT status, delivered, attempts FROM seen WHERE lead_id=?",
                             (lead_id,)).fetchone()
            if row and row[0] == "alerted":
                break
        if not row:
            return finish(False, "the watcher never saw the test lead. Meta is hiding leads from this token: "
                                 "check Leads access for the LeadAlerts system user.")
        if row[0] != "alerted":
            return finish(False, f"the test lead was seen but not every channel delivered (sent via: "
                                 f"{', '.join(json.loads(row[1])) or 'nothing'}). See checks.log for which failed.")
        took = int(time.time() - started)
        steps.append(f"alert went out via {', '.join(json.loads(row[1]))} after about {took} seconds")
        run_check(cfg, db, force_test_leads=True)
        again = db.execute("SELECT attempts FROM seen WHERE lead_id=?", (lead_id,)).fetchone()
        copies = (HOME / "alerts.log").read_text().count(f"[lead {lead_id}]")
        if again[0] != row[2] or copies != 1:
            return finish(False, "the same test lead alerted more than once")
        steps.append("ran the check again: the same lead did NOT alert a second time")
        passed = True
        return finish(True, f"A fake test lead alerted once (via {', '.join(json.loads(row[1]))}) "
                            f"in about {took} seconds and did not repeat.")
    except (AccessError, TransientError, RuntimeError) as e:
        return finish(False, f"stopped: {e}")
    finally:
        if lead_id:
            try:
                graph_test_lead_write("DELETE", cfg, page_token(cfg), lead_id=lead_id)
                if passed:
                    with open(HOME / "selftest_result.txt", "a") as f:
                        f.write("  removed the fake test lead from the form\n")
            except Exception:
                pass


def selftest_due(cfg, db):
    if (HOME / "run_selftest").exists():
        return "asked"
    every = as_int(cfg, "SELFTEST_EVERY_DAYS")
    last = get_state(db, "last_selftest")
    if every > 0 and last and now() - datetime.fromisoformat(last) >= timedelta(days=every):
        return "monthly"
    return None


# ---------------------------------------------------------------- watchdog (separate schedule, on this Mac)

STALE_MINUTES = 15


def last_check_time():
    log = HOME / "checks.log"
    if not log.exists():
        return None
    for line in reversed(log.read_text().splitlines()):
        if " | WATCHDOG:" in line or " | skipped: the previous check is still running" in line:
            continue
        try:
            dt = datetime.strptime(line[:19], "%Y-%m-%d %H:%M:%S")
            tz_tok = line[20:24].strip().split()[0] if len(line) > 20 else ""
            # During the November DST fall-back hour, CST is fold=1 and CDT is fold=0.
            fold = 1 if tz_tok == "CST" else 0
            return dt.replace(tzinfo=CHICAGO, fold=fold)
        except ValueError:
            continue
    return None


def watchdog(cfg):
    """Runs from its own schedule entry. Texts if the watcher has stopped checking or is crashing.
    Reads only local files, so it works even when Meta is unreachable."""
    path = HOME / "watchdog_state.json"
    try:
        st = json.loads(path.read_text())
    except (OSError, ValueError):
        st = {}
    last = last_check_time()
    err = HOME / "errors.log"
    err_size = err.stat().st_size if err.exists() else 0
    stale = last is None or now() - last > timedelta(minutes=STALE_MINUTES)
    crashing = err_size > st.get("err_size", 0)
    st["err_size"] = err_size
    problem = None
    if stale:
        problem = ("The lead watcher has not completed a check since "
                   + (chicago(last) if last else "it was installed")
                   + ". New leads are NOT alerting. Run this in Terminal to restart it:\n"
                     "bash ~/.smarter-poker/lead-watcher/install.sh")
    elif crashing:
        problem = ("The lead watcher is hitting program errors (see errors.log in its folder). "
                   "Checks may be incomplete. Re-run install.sh, and if it continues, ask Claude to look.")
    elif ("imessage" in channels(cfg)
          and cfg.get("IMESSAGE_VERIFY", "on").lower() == "on"
          and cfg.get("IMESSAGE_TO")):
        latest = _messages_latest_outgoing(_messages_db_path(cfg), cfg["IMESSAGE_TO"])
        if latest and latest[3] != 0 and not latest[1] and not latest[2]:
            problem = (f"Text alerts to {cfg['IMESSAGE_TO']} are failing with {_messages_error_label(latest[3])}. "
                       f"Check iPhone Settings -> Messages -> Send & Receive (make sure the phone number is checked "
                       f"for iMessage) or Messages on the Mac.")
    last_alert = st.get("last_alert")
    if problem:
        kind = "stale" if stale else ("crash" if crashing else "imessage")
        if not last_alert or st.get("kind") != kind or now() - datetime.fromisoformat(last_alert) >= timedelta(hours=6):
            st["last_alert"] = now().isoformat()
            st["kind"] = kind
            title = ("LEAD WATCHER HAS STOPPED" if stale
                     else "LEAD WATCHER PROGRAM ERRORS" if crashing
                     else "TEXT ALERTS ARE NOT DELIVERING")
            notice(cfg, now().strftime(f"watchdog-{kind} %Y-%m-%d %H:%M"), title, problem)
    elif last_alert and st.get("kind") in ("stale", "imessage"):
        was_kind = st.get("kind")
        st["last_alert"] = None
        if was_kind == "imessage":
            notice(cfg, now().strftime("watchdog-imessage-ok %Y-%m-%d %H:%M"), "Text alerts are delivering again",
                   f"Messages confirmed delivery to {cfg['IMESSAGE_TO']} again.")
        else:
            notice(cfg, now().strftime("watchdog-ok %Y-%m-%d %H:%M"), "Lead watcher is running again",
                   f"Checks have resumed. Last check: {chicago(last)}.")
    try:
        _check_funnel_and_creative_health(cfg, st)
    except Exception:
        pass
    st["last_run"] = now().isoformat()
    path.write_text(json.dumps(st))
    return 0


def gap_notice(cfg, db):
    """On every scheduled run: if the previous run was long ago, the Mac was asleep, off or logged out."""
    prev = get_state(db, "last_run_at")
    set_state(db, "last_run_at", now().isoformat())
    if prev and now() - datetime.fromisoformat(prev) > timedelta(minutes=20):
        notice(cfg, now().strftime("gap %Y-%m-%d %H:%M"), "LEAD WATCHER WAS OFF FOR A WHILE",
               f"It did not run between {chicago(datetime.fromisoformat(prev))} and {chicago(now())} "
               f"(the Mac was asleep, off or logged out). It is running again, and any leads from that "
               f"window are alerting now.")
        log_check(f"gap detected: no runs since {prev}")


# ---------------------------------------------------------------- commands

def doctor(cfg):
    ok = True

    def line(good, text):
        nonlocal ok
        ok = ok and good
        print(("OK    " if good else "FIX   ") + text)

    problem = token_problem(cfg["META_TOKEN"])
    line(not problem, "access token is saved and shaped correctly" if not problem else problem)
    if not problem:
        try:
            token = page_token(cfg)
            form = graph_get(f"{cfg['GRAPH_BASE']}/{cfg['FORM_ID']}", token, {"fields": "id,name,status"})
            line(True, f"Meta accepts the token and the form is readable ({form.get('name', cfg['FORM_ID'])})")
            _, ids, bad = fetch_all_leads(cfg, token, now() - timedelta(days=1))
            line(not bad, f"all {len(ids)} lead forms on the Page can be read" if not bad else "; ".join(bad))
        except (AccessError, TransientError) as e:
            line(False, f"Meta refused: {e}")
    chans = channels(cfg)[1:]
    line(bool(chans), f"alerts go to: {', '.join(chans) or 'nowhere'}")
    if "email" in chans:
        line(bool(cfg["ALERT_EMAIL_TO"] and cfg["SMTP_PASSWORD"]),
             "backup alert emails are set up" if cfg["ALERT_EMAIL_TO"] and cfg["SMTP_PASSWORD"]
             else "the email alert channel is on but has no address or mailbox password")
    if "sms" in chans:
        to_num = (cfg.get("SMS_TO") or cfg.get("IMESSAGE_TO") or "").strip()
        line(bool(to_num), f"Twilio SMS recipient is set ({to_num})" if to_num
             else "SMS alerts are on but no phone number is set (SMS_TO / IMESSAGE_TO)")
        tw_ok, tw_detail = _twilio_account_check(cfg)
        line(tw_ok, tw_detail)
        bal, cur = _twilio_balance(cfg)
        try:
            floor = float(cfg.get("SMS_LOW_BALANCE_USD") or 10)
        except ValueError:
            floor = 10.0
        if bal is not None:
            line(bal >= floor, f"Twilio SMS balance is ${bal:.2f} {cur}" + (f" (low: below ${floor:.2f})" if bal < floor else ""))
    if "imessage" in chans:
        line(bool(cfg["IMESSAGE_TO"]), "a phone number is set for text alerts" if cfg["IMESSAGE_TO"]
             else "text alerts are on but no phone number is set")
        if cfg["IMESSAGE_TO"] and cfg.get("IMESSAGE_VERIFY", "on").lower() == "on":
            db_path = _messages_db_path(cfg)
            if not _messages_db_readable(db_path):
                print(f"INFO  Messages chat.db not readable ({db_path}); grant Full Disk Access to verify iMessage delivery")
            else:
                latest = _messages_latest_outgoing(db_path, cfg["IMESSAGE_TO"])
                if latest:
                    _, is_sent, is_delivered, err, svc = latest
                    if err != 0 and not is_sent and not is_delivered:
                        line(False, f"latest {svc or 'iMessage'} to {cfg['IMESSAGE_TO']} failed: {_messages_error_label(err)}")
                    elif is_sent or is_delivered:
                        line(True, f"latest {svc or 'iMessage'} to {cfg['IMESSAGE_TO']} was delivered cleanly")
    wb = welcome_blocker(cfg)
    print("INFO  welcome emails: " + ("on" if not wb else f"off ({wb})"))
    eod_to = eod_recipient(cfg)
    eod_raw_h = (cfg.get("EOD_SUMMARY_HOUR") or "").strip().lower()
    try:
        eod_parsed_h = int(eod_raw_h) if eod_raw_h not in ("", "off", "none", "false") else -1
    except ValueError:
        eod_parsed_h = -1
    if eod_parsed_h < 0 or eod_parsed_h >= 24:
        print("INFO  end-of-day lead summary email: off")
    elif eod_to and cfg["SMTP_PASSWORD"]:
        eh, em = eod_parsed_h, max(0, min(59, as_int(cfg, "EOD_SUMMARY_MINUTE")))
        when = f"12:{em:02d} AM Central (completed day)" if eh == 0 else f"{eh % 12 or 12}:{em:02d} {'PM' if eh >= 12 else 'AM'} Central"
        line(True, f"end-of-day lead summary email goes to {eod_to} at {when}")
    else:
        print("INFO  end-of-day lead summary email: off (needs EOD_SUMMARY_EMAIL_TO/NOTICE_EMAIL_TO and mailbox password)")
    if cfg["SMTP_PASSWORD"]:
        why = mail_login(cfg)
        line(not why, f"the {cfg['SMTP_USER']} mailbox accepts the saved password" if not why else why)
        try:
            dns = mail_dns_problems(cfg)
            line(not dns, "the domain's anti-spam records (SPF, DKIM, DMARC) are in place" if not dns
                 else "email may go to spam: " + "; ".join(dns))
        except TransientError as e:
            print(f"INFO  could not check the domain's anti-spam records right now ({e})")
    lb = list_blocker(cfg)
    if lb:
        print(f"INFO  marketing list sync: {lb}")
    else:
        try:
            st = db_rpc(cfg, "fn_lead_capture_stats", {})
            lead_cnt = st.get("leads", "?") if isinstance(st, dict) else "?"
            line(isinstance(st, dict) and "leads" in st, f"the marketing list accepts this watcher ({lead_cnt} leads saved so far)")
        except ListSyncError as e:
            if cfg["LIST_SYNC"].lower() == "auto":
                print(f"INFO  marketing list not online yet ({e}); sync starts by itself once it is")
            else:
                line(False, f"the marketing list refused this watcher: {e}")
    mode = oct((HOME / ".env").stat().st_mode & 0o777) if (HOME / ".env").exists() else None
    line(mode == "0o600", "settings file is private to this user" if mode == "0o600"
         else f"settings file permissions are {mode}, expected 0o600")
    print("INFO  conversion alerts: " + ("on" if (cfg.get("CONVERSION_ALERTS") or "off").lower() == "on" else "off"))
    td = max(0, as_int(cfg, "TEXT_ALERT_DELAY_SECONDS"))
    print(f"INFO  text alert delay: {td}s ({td / 60:.1f} min after receipt)" if td > 0 else "INFO  text alert delay: immediate (0s)")
    bdir = (cfg.get("BACKUP_ARCHIVE_DIR") or "").strip()
    if bdir:
        bp = Path(bdir)
        no_env = not any(bp.glob(".env*")) if bp.exists() else True
        has_code = (bp / "lead_watcher.py").is_file() and (bp / "seen.backup.db").is_file()
        line(has_code and no_env,
             f"off-Mac sanitized backup is present at {bdir} (zero secrets)" if (has_code and no_env)
             else f"off-Mac backup issue at {bdir} (present={has_code}, clean={no_env})")
    if sys.platform == "darwin" and cfg.get("SMTP_INSECURE_TEST") != "yes":
        try:
            pm = subprocess.run(["pmset", "-g"], capture_output=True, text=True, timeout=5)
            m = re.search(r"^\s*sleep\s+(\d+)", pm.stdout, re.M)
            if m:
                sval = int(m.group(1))
                line(sval == 0, "Mac sleep is disabled (sleep=0) for uninterrupted alerts" if sval == 0
                     else f"Mac sleep is set to {sval} min (set sleep=0 so polling never pauses)")
        except Exception:
            pass
    return 0 if ok else 1


def show(db):
    rows = db.execute("SELECT lead_id, submitted_at, status, delivered, is_test, ad_name, welcome_status, list_status "
                      "FROM seen ORDER BY submitted_at").fetchall()
    print(f"SEEN LIST ({len(rows)} leads; IDs, times and ad names only)")
    for lead_id, submitted, status, delivered, is_test, ad, welcome, listed in rows:
        print(f"  {lead_id} | submitted {chicago(parse_time(submitted))} | {status}"
              f"{' | TEST' if is_test else ''} | ad: {ad or 'not provided'} | "
              f"sent via {', '.join(json.loads(delivered)) or 'nothing'} | welcome email: {welcome or 'none'}"
              f"{'' if is_test else ' | marketing list: ' + (listed or 'waiting')}")
    print("\nCHECK LOG (last 30 lines)")
    log = HOME / "checks.log"
    for line in (log.read_text().splitlines()[-30:] if log.exists() else ["  (no checks yet)"]):
        print("  " + line)


def keep_good_copy(db=None):
    """After a clean run, remember this exact program as the last known good one (used for rollback).
    Compares errors.log growth against last acknowledged error size so one historic stderr byte never
    freezes lead_watcher.good.py forever."""
    me, good, err = Path(__file__).resolve(), HOME / "lead_watcher.good.py", HOME / "errors.log"
    err_size = err.stat().st_size if err.exists() else 0
    last_err = int(get_state(db, "last_good_err_size", "0")) if db is not None else 0
    if err_size > last_err:
        return
    data = me.read_bytes()
    if not good.exists() or hashlib.sha256(good.read_bytes()).digest() != hashlib.sha256(data).digest():
        tmp = HOME / "lead_watcher.good.tmp"
        tmp.write_bytes(data)
        os.replace(tmp, good)
        if db is not None:
            set_state(db, "last_good_err_size", err_size)
        log_check(f"version {VERSION} ran clean and is now the last known good copy")


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "check"
    if cmd not in ("check", "once", "baseline", "selftest", "doctor", "show", "watchdog", "mailcheck", "eod"):
        print(__doc__)
        return 2
    HOME.mkdir(parents=True, exist_ok=True)
    cfg = load_config()
    if cmd == "doctor":
        return doctor(cfg)
    if cmd == "watchdog":
        return watchdog(cfg)
    if cmd == "mailcheck":      # exit 0 accepted, 3 rejected, 4 could not tell
        why = mail_login(cfg)
        return 0 if not why else 3 if "rejected" in why else 4
    db = open_db()
    if cmd == "show":
        show(db)
        return 0
    if cmd == "eod":
        args = argv[2:]
        dry_run = "--dry-run" in args
        preview = "--preview" in args
        weekly = True if "--weekly" in args else None
        dates = [a for a in args if not a.startswith("--")]
        if dates:
            target_date = date.fromisoformat(dates[0])
        else:
            local = now().astimezone(CHICAGO)
            target_date = (local - timedelta(days=1)).date() if not preview else local.date()
        to_addr = eod_recipient(cfg)
        if not dry_run and not (to_addr and cfg["SMTP_PASSWORD"]):
            print("End-of-day summary needs EOD_SUMMARY_EMAIL_TO (or NOTICE_EMAIL_TO) and SMTP_PASSWORD.", file=sys.stderr)
            return 1
        token, by_id = None, {}
        if not token_problem(cfg["META_TOKEN"]):
            try:
                token = page_token(cfg)
                fetched, _, _ = fetch_all_leads(cfg, token, now() - timedelta(days=3), db)
                by_id = {l["id"]: l for l in fetched}
            except (AccessError, TransientError):
                token, by_id = None, {}
        msg, count = build_eod_summary(cfg, db, target_date, token=token, by_id=by_id,
                                       to_addr=to_addr, preview=preview, include_weekly=weekly)
        if dry_run:
            print(f"To: {msg['To']}\nSubject: {msg['Subject']}\n\n{msg.get_body(('plain',)).get_content()}")
            return 0
        smtp_send(cfg, msg)
        if not preview and target_date < now().astimezone(CHICAGO).date():
            set_state(db, "last_eod_summary", target_date.strftime("%Y-%m-%d"))
        log_check(f"end-of-day lead summary {'(preview) ' if preview else ''}sent to {to_addr} for {target_date.isoformat()} | leads {count}")
        print(f"Sent '{msg['Subject']}' to {to_addr} ({count} leads).")
        return 0
    lock = open(HOME / ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log_check("skipped: the previous check is still running")
        return 0
    if cmd == "baseline":
        return run_check(cfg, db, baseline=True)
    if cmd == "selftest":
        return 0 if selftest(cfg, db) else 1
    if cmd == "once":
        return run_check(cfg, db)
    # "check": what the schedule calls every 5 minutes. A check, housekeeping, a pause, a second check.
    gap_notice(cfg, db)
    check_cache = {}
    rc = run_check(cfg, db, cache=check_cache)
    eod_res = None
    if rc == 0:
        why = selftest_due(cfg, db)
        if why:
            try:
                (HOME / "run_selftest").unlink()
            except OSError:
                pass
            selftest(cfg, db, why)
        if not get_state(db, "last_selftest"):
            set_state(db, "last_selftest", now().isoformat())   # start the monthly clock
        daily_report(cfg, db)
        eod_res = eod_summary(cfg, db, token=check_cache.get("token"), by_id=check_cache.get("by_id"))
    test_email_request(cfg, db)
    if rc == 0 and eod_res is not False:
        keep_good_copy(db)
        sync_offmac_backup(cfg, db)
    pause = as_int(cfg, "SECOND_CHECK_AFTER")
    extra = max(1, as_int(cfg, "EXTRA_CHECKS_PER_RUN"))
    if pause > 0:
        for _ in range(extra):
            cd_raw = get_state(db, "meta_cooldown_until")
            if cd_raw:
                try:
                    if now() < datetime.fromisoformat(cd_raw):
                        break   # cooling down from Meta rate limit: exit cleanly, do not sleep-hammer
                except ValueError:
                    pass
            eff_pause = pause
            usage_pct = _META_USAGE.get("max_pct", 0.0)
            if usage_pct >= 85:
                eff_pause = max(pause * 4, 150)
            elif usage_pct >= 70:
                eff_pause = max(pause * 2, 75)
            time.sleep(eff_pause)
            rc = run_check(load_config(), db, cache=check_cache, fast_tick=True)
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv))
