#!/usr/bin/env bash
# Finite qualification tool build. No source credentials or release operation.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" == --check ]]; then
  [[ $# == 1 ]]
  bash -n "${BASH_SOURCE[0]}"
  node --check "$here/leaderboard-native-function-batch.mjs"
  test -s "$here/leaderboard-native-function-batch.Dockerfile"
  bash -n "$here/../ci/ubuntu-apt.sh"
  test -s "$here/../ci/ubuntu-apt-mirrors.txt"
  exit 0
fi
[[ $# == 1 && -d "$1" ]] || { echo 'Owned Build Scratch Parent Required.' >&2; exit 1; }
for command in docker node curl sha256sum tar timeout; do command -v "$command" >/dev/null; done
scratch="$(mktemp -d "$1/leaderboard-native-build.XXXXXX")"
chmod 700 "$scratch"
cleanup() { local result=$?; trap - EXIT; rm -rf -- "$scratch" || result=1; [[ ! -e "$scratch" ]] || result=1; exit "$result"; }
trap cleanup EXIT
curl --fail --silent --show-error https://ftp.postgresql.org/pub/source/v17.11/postgresql-17.11.tar.bz2 -o "$scratch/postgresql-17.11.tar.bz2"
printf '%s  %s\n' dd27f2b3c59e73ed14aa3324901242bf69a032a6347805f274e6260322d42979 "$scratch/postgresql-17.11.tar.bz2" | sha256sum -c -
tar -xOf "$scratch/postgresql-17.11.tar.bz2" postgresql-17.11/src/bin/pg_dump/pg_dump.c > "$scratch/pg_dump.c"
node "$here/leaderboard-native-function-batch.mjs" "$scratch/pg_dump.c" "$scratch/pg_dump-batched.c"
cp "$here/leaderboard-native-function-batch.Dockerfile" "$scratch/Dockerfile"
# The image installs its Ubuntu packages through the one CI entry point and
# its one mirror list, never a private copy (2026-11-19).
cp "$here/../ci/ubuntu-apt.sh" "$here/../ci/ubuntu-apt-mirrors.txt" "$scratch/"
# NATIVE_IMAGE_DEBS names a folder the caller keeps between runs. Its packages go into the
# build; when it holds none, the ones this build downloads are left there.
mkdir "$scratch/debs"
: > "$scratch/debs/none"
kept="${NATIVE_IMAGE_DEBS:-}"
if [[ -n "$kept" ]] && compgen -G "$kept/*.deb" >/dev/null; then cp "$kept"/*.deb "$scratch/debs/"; fi
# Bounded inside the step's 8 minutes so a stalled build names its stage instead of
# being killed silently by the runner with the log still in scratch.
build_status=0
timeout --kill-after=15 390 docker build --progress=plain --iidfile "$scratch/image-id" "$scratch" > "$scratch/build.log" 2>&1 || build_status=$?
if [[ $build_status != 0 ]]; then
  echo 'Pinned Native Qualification Client Build Failed.' >&2
  [[ $build_status != 124 ]] || echo 'Pinned Native Qualification Client Build Exceeded 390 Seconds.' >&2
  tail -40 "$scratch/build.log" >&2
  exit 1
fi
image="$(cat "$scratch/image-id")"
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
if [[ -n "$kept" ]] && ! grep -q 'Installed from the kept packages.' "$scratch/build.log"; then
  # Only a convenience for the next run: it never decides this one.
  rm -rf "$kept"; mkdir -p "$kept"
  if container="$(docker create "$image")"; then
    docker cp "$container:/var/cache/ca-kept-debs/." "$kept/" || echo '::warning::The packages were not kept.' >&2
    docker rm "$container" >/dev/null || true
    rm -rf "$kept/partial" "$kept/lock"
  fi
fi
# No database URL, credentials, public ports or external network reachability.
docker run --rm --network none --user postgres --entrypoint /usr/local/bin/node \
  --mount "type=bind,src=$here,dst=/harness,readonly" \
  --mount "type=bind,src=$here/../../.github,dst=/.github,readonly" \
  -e LEADERBOARD_NATIVE_BATCH_TEST=1 -e LEADERBOARD_NATIVE_BATCH_CONTAINER=1 \
  -e LEADERBOARD_NATIVE_BATCH_SCRATCH=/tmp/native-batch-fixture \
  -e LEADERBOARD_NATIVE_BATCH_CLIENT=/opt/lb-native/bin/pg_dump \
  -e LEADERBOARD_NATIVE_BATCH_STOCK=/opt/lb-native/bin/pg_dump-stock \
  -e LEADERBOARD_NATIVE_BATCH_RUNTIME_BIN=/usr/lib/postgresql/bin \
  "$image" --test /harness/leaderboard-native-function-batch.test.mjs
[[ -n "${GITHUB_ENV:-}" ]] || { echo 'Exact Qualification Image Requires Owning Provider Job.' >&2; exit 1; }
printf 'LEADERBOARD_NATIVE_BATCH_IMAGE=%s\n' "$image" >> "$GITHUB_ENV"
echo 'Pinned Native Client Built And Actual Stock-Parity Fixture Passed.'
