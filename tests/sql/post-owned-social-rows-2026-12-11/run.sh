#!/usr/bin/env bash
# Native proof of 20261211235439 (a post's media, comments, likes and story
# views follow the post; check-ins are owner-and-friends) on a real PostgreSQL. A throwaway cluster gets
# fixture.sql, production's own fn_can_view_post and fn_are_friends (from
# supabase/bootstrap/pokeriq-20261203.sql), social_posts' read policies and a
# small cast (after_fns.sql). Every case runs BEFORE the migration, AFTER it
# and AFTER a second install, as PostgREST does: connected as authenticator,
# SET ROLE, JWT claims in request.jwt.claims.
#
#   PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/post-owned-social-rows-2026-12-11/run.sh
#
# Exit 0 only when every AFTER and AGAIN case passes and each case marked
# (fails before) did fail before the migration.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../../.." && pwd)
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MIG="$ROOT/supabase/migrations/20261211235439_a_private_post_s_media_comments_likes_and_story_views_follow.sql"
WORK=$(mktemp -d /tmp/post-owned-social-proof.XXXXXX); chmod 755 "$WORK"
AS=(); if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; AS=(runuser -u postgres --); fi
cleanup() { "${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses='' -k $WORK -c fsync=off" -l "$WORK/log.txt" -w start >/dev/null
P=(psql -h "$WORK" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/fixture.sql"
python3 -I "$ROOT/tests/sql/access-rules-2026-12-08/tools/extract_fn.py" "$ROOT/supabase/bootstrap/pokeriq-20261203.sql" \
  fn_are_friends fn_can_view_post > "$WORK/prod_fns.sql"
"${P[@]}" -f "$WORK/prod_fns.sql"
"${P[@]}" -f "$HERE/after_fns.sql"
for fn in fn_are_friends fn_can_view_post; do
  n=$("${P[@]}" -At -c "SELECT count(*) FROM pg_proc WHERE proname = '$fn'")
  [ "$n" = 1 ] || { echo "production body of $fn not loaded"; exit 1; }
done

A='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000a"}'
F='{"role":"authenticated","sub":"00000000-0000-0000-0000-00000000000f"}'
S='{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000005"}'
ANON='{"role":"anon"}'
q() {
  local role=$1 claims=$2 sql=$3 out
  if out=$(psql -h "$WORK" -U authenticator -d postgres -At -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate \
      -c "SET ROLE $role" -c "SELECT set_config('request.jwt.claims', '$claims', false)" -c "$sql" 2>&1); then
    printf '%s' "$out" | tail -n 1
  else
    printf 'ERR:%s' "$(printf '%s' "$out" | grep -oE '[0-9A-Z]{5}' | tail -n 1)"
  fi
}
pass=0; fail=0; before_fail=0; before_expected=0
check() { # phase name got want [fails-before]
  local phase=$1 name=$2 got=$3 want=$4 fb=${5:-} ok
  if [ "$got" = "$want" ]; then ok=1; else ok=0; fi
  if [ "$phase" = before ]; then
    if [ -n "$fb" ]; then before_expected=$((before_expected+1)); [ $ok = 0 ] && before_fail=$((before_fail+1)); fi
    printf '%-6s %-4s %s (got %s)\n' before "$([ $ok = 1 ] && echo pass || echo FAIL)" "$name" "$got"
    return
  fi
  if [ $ok = 1 ]; then pass=$((pass+1)); printf '%-6s pass %s\n' "$phase" "$name"
  else fail=$((fail+1)); printf '%-6s FAIL %s: got [%s] want [%s]\n' "$phase" "$name" "$got" "$want"; fi
}
paths() { q "$1" "$2" "SELECT coalesce(string_agg(storage_path, ',' ORDER BY storage_path), '-') FROM public.social_media"; }
count() { q "$1" "$2" "SELECT count(*) FROM public.$3"; }
cases() {
  local ph=$1
  check "$ph" "anon sees only the public post's media" "$(paths anon "$ANON")" "a/public.jpg" fb
  check "$ph" "a stranger sees only the public post's media" "$(paths authenticated "$S")" "a/public.jpg" fb
  check "$ph" "a friend sees public and friends media, not only_me, private or deleted" "$(paths authenticated "$F")" "a/friends.jpg,a/public.jpg" fb
  check "$ph" "the author sees every upload, including the unposted one" "$(paths authenticated "$A")" \
    "a/deleted.jpg,a/friends.jpg,a/not-yet-posted.jpg,a/only-me.jpg,a/private.jpg,a/public.jpg"
  check "$ph" "anon reads no comment on an only_me or friends post" "$(count anon "$ANON" social_post_comments)" "1" fb
  check "$ph" "a stranger reads only the public post's comment" "$(count authenticated "$S" social_post_comments)" "1" fb
  check "$ph" "a friend reads the public and friends comments" "$(count authenticated "$F" social_post_comments)" "2" fb
  check "$ph" "the author reads all three comments" "$(count authenticated "$A" social_post_comments)" "3"
  check "$ph" "a stranger sees only the public post's like" "$(count authenticated "$S" social_likes)" "1" fb
  check "$ph" "a friend sees their own likes" "$(q authenticated "$F" "SELECT count(*) FROM public.social_likes WHERE user_id = auth.uid()")" "2"
  check "$ph" "anon cannot read story views" "$(count anon "$ANON" social_story_views)" "0" fb
  check "$ph" "a stranger cannot read who viewed a story" "$(count authenticated "$S" social_story_views)" "0" fb
  check "$ph" "the viewer reads their own view" "$(count authenticated "$F" social_story_views)" "1"
  check "$ph" "the story's author reads who viewed it" "$(count authenticated "$A" social_story_views)" "1"
  check "$ph" "anon cannot read anyone's check-ins" "$(count anon "$ANON" venue_checkins)" "0" fb
  check "$ph" "a stranger reads only their own check-in" "$(q authenticated "$S" "SELECT coalesce(string_agg(message, ',' ORDER BY message), '-') FROM public.venue_checkins")" "stranger checkin" fb
  check "$ph" "a friend reads the author's check-in" "$(q authenticated "$F" "SELECT coalesce(string_agg(message, ','), '-') FROM public.venue_checkins")" "at the Bellagio"
  check "$ph" "the author reads their own check-in" "$(q authenticated "$A" "SELECT coalesce(string_agg(message, ','), '-') FROM public.venue_checkins")" "at the Bellagio"
  check "$ph" "service_role still reads every media row" "$(q service_role '{"role":"service_role"}' "SELECT count(*) FROM public.social_media")" "6"
}
cases before
"${P[@]}" -f "$MIG"
cases after
"${P[@]}" -f "$MIG"
cases again
echo "after/again: $pass passed, $fail failed; fails-before cases that failed before: $before_fail of $before_expected"
[ "$fail" = 0 ] && [ "$before_fail" = "$before_expected" ]
