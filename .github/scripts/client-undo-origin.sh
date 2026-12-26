#!/usr/bin/env bash
# THE CLIENT UNDO, ON THE ORIGIN HOST (2026-12-25).
#
# Piped to `bash -s` by the undo-client job of publish-club-arena-transaction.yml,
# inside the one publisher and under its production lock. It serves again a
# release this host already holds and has served; it never receives new bytes.
#
#   inspect  ROOT                          one JSON object: what is served, and for
#                                          every retained release its terms revision
#                                          and the database names it calls
#   activate ROOT TARGET EXPECTED STAGE MODE
#            proves TARGET byte for byte and that every file it asks for is still
#            in the runtime pool, then moves `current` from EXPECTED to it.
#            MODE rehearse does all of that except the move.
set -euo pipefail
COMMAND="${1:-}"
ROOT="${2:-}"
[ "$ROOT" = /srv/club-arena ] || [ "${CLIENT_UNDO_TEST_ROOT:-}" = "$ROOT" ] \
  || { echo "the origin root handed to the undo is '$ROOT', not /srv/club-arena; refusing to touch it" >&2; exit 1; }
for DIRECTORY in "$ROOT" "$ROOT/incoming" "$ROOT/releases" "$ROOT/pool" "$ROOT/pool/assets" "$ROOT/pool/fonts"; do
  if [ ! -d "$DIRECTORY" ] || [ -L "$DIRECTORY" ]; then
    echo "origin layout: $DIRECTORY is not a plain directory; found: $(ls -ld -- "$DIRECTORY" 2>&1 || true)" >&2
    exit 1
  fi
done
[ -L "$ROOT/current" ] \
  || { echo "$ROOT/current is not a symlink; found: $(ls -ld -- "$ROOT/current" 2>&1 || true)" >&2; exit 1; }

if [ "$COMMAND" = inspect ]; then
  exec python3 - "$ROOT" <<'PYTHON_INSPECT'
import json
import os
import re
import sys

root = sys.argv[1]
TERMS = re.compile(rb'["\'`](\d{4}-\d{2}-\d{2}-[0-9a-f]{16})["\'`]')
RPC = re.compile(rb'\.rpc\(["\'`]([a-z_][a-z0-9_]{2,62})["\'`]')
TABLE = re.compile(rb'\.from\(["\'`]([a-z_][a-z0-9_]{2,62})["\'`]')
releases = []
for sha in os.listdir(root + '/releases'):
    path = f'{root}/releases/{sha}'
    if not re.fullmatch(r'[0-9a-f]{40}', sha) or os.path.islink(path):
        continue
    try:
        with open(path + '/build-info.json', encoding='utf-8') as handle:
            info = json.load(handle)
    except (OSError, ValueError):
        continue
    if info.get('ca_sha') != sha or not isinstance(info.get('built_at'), str):
        continue
    terms, rpcs, tables = set(), set(), set()
    for name in os.listdir(path + '/assets'):
        if not name.endswith('.js'):
            continue
        with open(f'{path}/assets/{name}', 'rb') as handle:
            body = handle.read()
        if name.startswith('legalDates-'):
            terms.update(TERMS.findall(body))
        rpcs.update(RPC.findall(body))
        tables.update(TABLE.findall(body))
    text = lambda values: sorted(v.decode() for v in values)
    releases.append({'sha': sha, 'built_at': info['built_at'], 'terms': text(terms),
                     'rpcs': text(rpcs), 'tables': text(tables)})
releases.sort(key=lambda r: r['built_at'], reverse=True)
print(json.dumps({'current': os.path.basename(os.readlink(root + '/current')), 'releases': releases}))
PYTHON_INSPECT
fi

[ "$COMMAND" = activate ] || { echo "unknown undo command '$COMMAND'" >&2; exit 1; }
TARGET="${3:-}"
EXPECTED="${4:-}"
STAGE_NAME="${5:-}"
MODE="${6:-}"
[[ "$TARGET" =~ ^[0-9a-f]{40}$ ]] \
  || { echo "the release to serve again is not one full lowercase SHA: '$TARGET'" >&2; exit 1; }
[[ "$EXPECTED" =~ ^[0-9a-f]{40}$ ]] \
  || { echo "the release being undone is not one full lowercase SHA: '$EXPECTED'" >&2; exit 1; }
[[ "$STAGE_NAME" =~ ^undo\.[0-9]+\.[0-9]+$ ]] \
  || { echo "the staging name '$STAGE_NAME' is not undo.<run>.<attempt>" >&2; exit 1; }
case "$MODE" in
  apply | rehearse) ;;
  *) echo "the undo mode is '$MODE', not apply or rehearse" >&2; exit 1 ;;
esac
RELEASE="$ROOT/releases/$TARGET"
NEXT="$ROOT/.$STAGE_NAME"
CHECK="$ROOT/incoming/.manifest-check.$STAGE_NAME"
[ ! -L "$ROOT/.publish.lock" ] \
  || { echo "the publish lock is a symlink to $(readlink "$ROOT/.publish.lock"); refusing to serialize against it" >&2; exit 1; }
trap 'rm -f -- "$NEXT" "$CHECK"' EXIT
exec 9>"$ROOT/.publish.lock"
flock -w 45 9 \
  || { echo "another publish held the publish lock for 45 seconds; nothing was changed" >&2; exit 1; }
[ "$(readlink "$ROOT/current")" = "$ROOT/releases/$EXPECTED" ] \
  || { echo "players are served $(readlink "$ROOT/current"), not the $EXPECTED this undo was checked against; nothing was changed" >&2; exit 75; }
if [ ! -d "$RELEASE" ] || [ -L "$RELEASE" ] || [ ! -s "$RELEASE/.release-manifest.sha256" ]; then
  echo "$RELEASE is not a sealed release on this host; nothing was changed" >&2
  exit 1
fi
if find "$RELEASE" ! -type d ! -type f -print -quit | grep -q .; then
  echo "release $TARGET holds something that is not a plain file; nothing was changed" >&2
  exit 1
fi
(
  cd "$RELEASE"
  find . -type f ! -path './.release-manifest.sha256' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > "$CHECK"
)
cmp -s "$CHECK" "$RELEASE/.release-manifest.sha256" \
  || { echo "the files under $RELEASE are not the files it was sealed with; nothing was changed" >&2; exit 1; }
python3 - "$RELEASE" "$ROOT/pool" "$TARGET" <<'PYTHON_PROVE'
import filecmp
import json
import os
import sys

release, pool, sha = sys.argv[1:]
with open(release + '/build-info.json', encoding='utf-8') as handle:
    if json.load(handle).get('ca_sha') != sha:
        raise SystemExit('the release does not name its own SHA; nothing was changed')
for kind in ('assets', 'fonts'):
    for folder, _, names in os.walk(f'{release}/{kind}'):
        for name in names:
            path = os.path.join(folder, name)
            relative = os.path.relpath(path, release)
            # fonts.css is served through `current`, so it moves with it.
            if relative == 'fonts/fonts.css':
                continue
            served = os.path.join(pool, relative)
            if not os.path.isfile(served) or os.path.islink(served) or not filecmp.cmp(path, served, shallow=False):
                raise SystemExit(f'players would ask for {relative} and not get this release\'s copy; nothing was changed')
PYTHON_PROVE
ln -s "$RELEASE" "$NEXT"
[ -f "$NEXT/index.html" ] \
  || { echo "release $TARGET has no index.html; nothing was changed" >&2; exit 1; }
if [ "$MODE" = rehearse ]; then
  echo rehearsed
  exit 0
fi
mv -Tf "$NEXT" "$ROOT/current"
sync -f "$ROOT"
[ "$(readlink "$ROOT/current")" = "$RELEASE" ] \
  || { echo "the swap left players on $(readlink "$ROOT/current"), not $RELEASE" >&2; exit 1; }
echo undone
