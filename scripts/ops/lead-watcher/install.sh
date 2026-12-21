#!/bin/bash
# Installs (or re-installs) the Smarter Poker lead watcher on this Mac. Safe to run again any time.
#   bash ~/.smarter-poker/lead-watcher/install.sh
set -euo pipefail

DEST="$HOME/.smarter-poker/lead-watcher"
LABEL="poker.smarter.leadwatcher"
WLABEL="poker.smarter.leadwatchdog"
SRC="$(cd "$(dirname "$0")" && pwd)"
PY="$(command -v python3 || true)"
[ -n "$PY" ] || { echo "python3 was not found on this Mac."; exit 1; }

mkdir -p "$DEST" "$HOME/Library/LaunchAgents"
if [ "$SRC" != "$DEST" ]; then
  cp "$SRC/lead_watcher.py" "$DEST/lead_watcher.py"
  cp "$SRC/watchdog.py" "$DEST/watchdog.py"
  [ -f "$SRC/logo.png" ] && cp "$SRC/logo.png" "$DEST/logo.png"
fi
chmod 700 "$DEST"
[ -f "$DEST/.env" ] || printf 'META_TOKEN=\nCHANNELS=mac\nIMESSAGE_TO=\n' > "$DEST/.env"
chmod 600 "$DEST/.env"

setkey() {   # setkey NAME VALUE : replace that one line, keep the file private
  grep -v "^$1=" "$DEST/.env" > "$DEST/.env.tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$DEST/.env.tmp"
  mv "$DEST/.env.tmp" "$DEST/.env"; chmod 600 "$DEST/.env"
}
has() { grep -q "^$1=.\+" "$DEST/.env"; }

if ! has META_TOKEN; then
  echo "Paste the Meta System User token ONCE and press Return (nothing shows while you paste)."
  echo "Leave it blank to add it later."
  read -r -s TOKEN; echo
  [ -z "$TOKEN" ] || { setkey META_TOKEN "$TOKEN"; echo "Token saved."; }
fi

if ! has SMTP_PASSWORD; then
  echo "WELCOME EMAIL: type or paste the password for the Support@Smarter.Poker mailbox ONCE and press"
  echo "Return (nothing shows). This turns on the automatic welcome email to every new lead."
  echo "Leave it blank to keep welcome emails off."
  read -r -s PW; echo
  if [ -n "$PW" ]; then
    setkey SMTP_PASSWORD "$PW"
    case "$("$PY" "$DEST/lead_watcher.py" mailcheck >/dev/null 2>&1; echo $?)" in
      0) setkey WELCOME_EMAIL on
         echo "Mailbox password accepted. Welcome emails are ON."
         if ! has POSTAL_ADDRESS; then
           echo "Postal mailing address to show at the bottom of the welcome email (Return to skip):"
           read -r ADDR
           [ -z "$ADDR" ] || setkey POSTAL_ADDRESS "$ADDR"
         fi ;;
      3) setkey SMTP_PASSWORD ""; setkey WELCOME_EMAIL off
         echo "The mailbox REJECTED that password, so it was not saved and welcome emails stay OFF."
         echo "Run this installer again to re-enter it." ;;
      *) setkey WELCOME_EMAIL on
         echo "Could not reach the mail server to check the password. It is saved; the health check"
         echo "below and the test email will show whether it works." ;;
    esac
  fi
fi

# Schedule runs with 35s StartInterval and 10 follow-up checks at 35s spacing = uniform 35s real-time polling (~103 Meta calls/hr, well under Meta's 200/hr cap).
setkey SECOND_CHECK_AFTER 35
setkey EXTRA_CHECKS_PER_RUN 10
setkey FAST_LEAD_FETCH on
setkey CONVERSION_ALERTS on
if [ -d "/Volumes/SmarterArchives/agent-evidence/extreme-archive" ]; then
  setkey BACKUP_ARCHIVE_DIR "/Volumes/SmarterArchives/agent-evidence/extreme-archive/lead-watcher-backup"
fi

plist() {   # plist LABEL PROGRAM ARGUMENT SECONDS ERRORFILE
  cat > "$HOME/Library/LaunchAgents/$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key>
  <array><string>$PY</string><string>$DEST/$2</string><string>$3</string></array>
  <key>StartInterval</key><integer>$4</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>$DEST/$5</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$1.plist"
}
# Refuse to schedule a program that fails syntax or static undefined-name checks: keep whatever was running before.
"$PY" -m py_compile "$DEST/lead_watcher.py" "$DEST/watchdog.py" || { echo "The program files are damaged. Nothing was changed. Ask Claude to reinstall."; exit 1; }
"$PY" -c '
import ast, builtins, pathlib, sys
for p in [pathlib.Path(a) for a in sys.argv[1:]]:
    tree = ast.parse(p.read_text(), filename=str(p))
    mod = set(dir(builtins)) | {"__file__", "__name__", "__doc__", "__package__"}
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): mod.add(n.name)
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            for a in n.names: mod.add(a.asname or a.name.split(".")[0])
        elif isinstance(n, ast.Assign):
            for t in n.targets:
                for x in ast.walk(t):
                    if isinstance(x, ast.Name): mod.add(x.id)
    undef = []
    def chk(fn, outer):
        loc = set(outer)
        for a in fn.args.posonlyargs + fn.args.args + fn.args.kwonlyargs: loc.add(a.arg)
        if fn.args.vararg: loc.add(fn.args.vararg.arg)
        if fn.args.kwarg: loc.add(fn.args.kwarg.arg)
        def col(nd):
            for ch in ast.iter_child_nodes(nd):
                if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): loc.add(ch.name); continue
                if isinstance(ch, ast.Name) and isinstance(ch.ctx, ast.Store): loc.add(ch.id)
                elif isinstance(ch, ast.ExceptHandler) and ch.name: loc.add(ch.name)
                elif isinstance(ch, (ast.Import, ast.ImportFrom)):
                    for a in ch.names: loc.add(a.asname or a.name.split(".")[0])
                elif isinstance(ch, ast.comprehension):
                    for x in ast.walk(ch.target):
                        if isinstance(x, ast.Name): loc.add(x.id)
                col(ch)
        col(fn)
        def scn(nd, cv):
            for ch in ast.iter_child_nodes(nd):
                if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)): chk(ch, loc); continue
                if isinstance(ch, ast.Lambda): scn(ch.body, set(cv) | {a.arg for a in ch.args.args}); continue
                if isinstance(ch, ast.Name) and isinstance(ch.ctx, ast.Load) and ch.id not in loc and ch.id not in cv:
                    undef.append(f"{p.name}:{ch.lineno} ({fn.name}): {ch.id}")
                scn(ch, cv)
        scn(fn, set())
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)): chk(n, mod)
    if undef:
        sys.stderr.write("Undefined names: " + ", ".join(undef) + "\n")
        sys.exit(1)
' "$DEST/lead_watcher.py" "$DEST/watchdog.py" || { echo "Static safety check failed. Nothing was changed."; exit 1; }
plist "$LABEL" lead_watcher.py check 35 errors.log
plist "$WLABEL" watchdog.py run 600 watchdog_errors.log

echo
echo "Health check:"
"$PY" "$DEST/lead_watcher.py" doctor || echo "Something above says FIX. Sort that out, then run this installer again."
echo
echo "Installed in $DEST."
echo "  Lead checks: every 35 seconds (real-time, rate-limit safe).   Watchdog: every 10 minutes."
echo "  What it has done:  $PY $DEST/lead_watcher.py show"
echo "  Plain-language guide:  open $DEST/RUNBOOK.txt"
