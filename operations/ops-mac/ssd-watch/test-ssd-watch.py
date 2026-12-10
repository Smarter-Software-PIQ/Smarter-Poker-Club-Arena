#!/usr/bin/env python3
"""Tests for ssd-watch.py: fake ssd-paths outputs, --dry-run only, temp state. Run: python3 test-ssd-watch.py"""
import json, os, subprocess, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__))
def vols(ssd1=True, free_gib=40):
    v = {"ssd2_work": {"usable": True, "path": "/x", "freeBytes": int(free_gib * 2**30)},
         "ssd2_archives": {"usable": True}, "ssd1_work": {"usable": ssd1, "uuid": "U1", **({} if ssd1 else {"error": "diskutil failed"})},
         "ssd1_shared": {"usable": ssd1}, "ssd1_archives": {"usable": ssd1}}
    return {"volumes": v}
def run(d, paths):
    f = os.path.join(d, "in.json"); json.dump(paths, open(f, "w"))
    r = subprocess.run([sys.executable, os.path.join(HERE, "ssd-watch.py"), "--dry-run", "--input", f, "--state", os.path.join(d, "st.json")],
                       capture_output=True, text=True, env={k: v for k, v in os.environ.items() if k != "SUPABASE_ACCESS_TOKEN"})
    return r.returncode, r.stdout
ok = True
def check(name, cond, out):
    global ok
    print(("PASS " if cond else "FAIL ") + name); ok &= bool(cond)
    if not cond: print(out)
with tempfile.TemporaryDirectory() as d:
    rc, out = run(d, vols()); check("all usable: exit 0, nothing sent", rc == 0 and "would send" not in out, out)
    rc, out = run(d, vols(ssd1=False)); check("SSD1 gone: exit 1, three firing SsdVolumeUnusable", rc == 1 and out.count("'SsdVolumeUnusable', 'firing'") == 3 and "01a09b86" in out, out)
    rc, out = run(d, vols(ssd1=False)); check("still gone: no repeat event", rc == 1 and "would send" not in out, out)
    rc, out = run(d, vols(ssd1=True)); check("SSD1 back: exit 0, three resolved with new keys", rc == 0 and out.count("'resolved'") == 3 and ":resolved'" in out, out)
    rc, out = run(d, vols(free_gib=12)); check("SSD2 12 GiB: Ssd2LowFreeSpace firing warning", rc == 1 and "'Ssd2LowFreeSpace', 'firing', 'warning'" in out, out)
    rc, out = run(d, vols(free_gib=30)); check("SSD2 30 GiB: resolved", rc == 0 and "'Ssd2LowFreeSpace', 'resolved'" in out, out)
    rc, out = run(d, {"volumes": {"ssd2_work": {"usable": True, "freeBytes": 10, "path": "/x"}, "ssd1_work": {"usable": False, "error": "x'); drop table t; --"}}})
    check("quote in error is escaped", rc == 1 and "x''); drop table t" in out, out)
# 2026-12-10 (alerts 455278, 455282): a send that fails (here: lands, then db.sh exits non-zero, as a
# timed-out send under load did) must not lose the episode. The next run resends under the same key
# and, once the volume is back, still sends the resolve.
with tempfile.TemporaryDirectory() as d:
    ops = os.path.join(d, ".smarter-poker", "ops"); os.makedirs(ops)
    log, flag = os.path.join(d, "sent.sql"), os.path.join(d, "fail-once")
    open(flag, "w").close()
    db = os.path.join(ops, "db.sh")
    open(db, "w").write("#!/bin/sh\ncat >> '%s'\nif [ -e '%s' ]; then rm '%s'; exit 1; fi\necho 1\n" % (log, flag, flag))
    os.chmod(db, 0o755)
    st, inp = os.path.join(d, "st.json"), os.path.join(d, "in.json")
    env = {k: v for k, v in os.environ.items() if k != "SUPABASE_ACCESS_TOKEN"}; env["HOME"] = d
    def live(paths):
        json.dump(paths, open(inp, "w"))
        r = subprocess.run([sys.executable, os.path.join(HERE, "ssd-watch.py"), "--input", inp, "--state", st],
                           capture_output=True, text=True, env=env)
        return r.returncode, r.stdout + r.stderr
    one = {"volumes": {"ssd1_archives": {"usable": False, "uuid": "U", "error": "diskutil timed out"}}}
    rc, out = live(one)
    s1 = json.load(open(st))
    check("failed send: episode open and its event kept pending", rc != 0 and "volume:ssd1_archives" in s1["open"]
          and len(s1["pending"]) == 1 and s1["pending"][0][2] == "firing", out + json.dumps(s1))
    key = s1["pending"][0][1]
    rc, out = live({"volumes": {"ssd1_archives": {"usable": True}}})
    s2 = json.load(open(st)); sent = open(log).read()
    check("next run: firing resent under its first key, then resolved; nothing left open or pending",
          rc == 0 and sent.count(key) == 2 and ("volume:ssd1_archives:%s:resolved" % s1["open"]["volume:ssd1_archives"]["since"]) in sent
          and sent.index("'resolved'") > sent.rindex(key) and s2["open"] == {} and s2["pending"] == [], out + sent + json.dumps(s2))
sys.exit(0 if ok else 1)
