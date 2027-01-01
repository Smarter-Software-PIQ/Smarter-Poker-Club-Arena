#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
# Evaluate real rules offline with the monitoring stack's pinned Prometheus.
# break-does-not-silence-its-own-alarms.test.yml (2026-09-26) proves the
# alarms about the break are not muted by the break, and that long durations
# measured across breaks can fire at all.
# fleet-relative-throughput.test.yml (2026-10-15) proves the same-hour
# relative-drop alarm fires on the 2026-10-13 stall shape and stays quiet on
# a quiet hour, a short history, a tiny baseline and inside the break.
# database-replies-lost.test.yml (2026-11-05) proves the lost-reply alarms
# stay quiet on background loss, fire within a minute, split warning from
# critical and resolve after ten quiet minutes.
# reliability-controller-health.test.yml (2026-11-09) proves the controller's
# own health alerts fire on an old heartbeat, on a frozen textfile and on
# missing telemetry, and stay quiet on a ticking controller. Since 2026-11-11
# it also proves Stale names its cause (controller_not_ticking or
# health_textfile_frozen) and that series which existed and then disappear
# page once, as MetricsAbsent.
# designed-cash-closed-window.test.yml (2026-12-10, owner order) proves the
# fleet-floor rules stay quiet while fn_cash_hourly_table_range closes
# horse-only cash (poker_cash_designed_closed_window 1), page on the same stop
# without that read, and page a floor still dark 30 minutes after the window.
# seat-operation-latency.test.yml (2026-12-17) proves a slow buy-in, horse
# funding or cash-out fires with its cause (seat_function or database_wide),
# stays quiet when healthy and under 3 calls, and that one attempt past 10 s
# fires SeatOperationNearTimeout.
# table-count-follows-the-schedule.test.yml (2026-12-23) proves a big event that
# ends at its daily hour does not page as a lost shard and a real drop still does.
# Since 2027-01-01 it also replays two nights of production's own counts (5 tables to
# 2 stays quiet), proves a small floor that dies is heard by HorseFleetCollapsed and one
# that loses four in five tables by this alert after 40 minutes.
# release-gate-daily-window.test.yml (2026-12-24) proves the release gate alarm
# stays quiet between daily openings and fires when a whole day is missed.
# cash-pass-after-a-break.test.yml (2026-12-25) proves a cash pass lost right
# after a break fires once and a clean break does not.
# monitoring-host-isolation.test.yml (2026-12-18) proves the road-down alarm
# names which side failed: engine-01 without internet, or smarter.poker.
# hand-memory-domain-missing.test.yml (2026-11-12, HVH2D-EXE-002) proves the
# missing-domain alarm fires on the every-cash-showdown-hand shape and on a
# partial share, and stays quiet on a healthy fleet, below its 50-hand floor
# and on the exempt unsupported-variant reason.
# owner-alert-normal-states.test.yml (2026-12-31, owner list) proves every
# alert that can reach the owner stays silent on a quiet floor and through the
# scheduled break and its restart, and still fires for its own fault.
#
# engine-main-thread-full.test.yml (2027-01-01) replays December 31 minute by
# minute: the full main thread is heard at 8:42 PM, and December 27, the busiest
# evening with no late cash hands, stays quiet.
#
# One processor each, as many files at once as the machine has (2026-12-26): one
# file takes seven of the eleven minutes they took in a line. xargs fails when
# any file does.
rule_tests=(
  fleet-throughput.test.yml
  break-does-not-silence-its-own-alarms.test.yml
  fleet-relative-throughput.test.yml
  lightning-abandoned-and-engine-memory.test.yml
  mtt-started-late.test.yml
  engine-release-owner.test.yml
  database-replies-lost.test.yml
  reliability-controller-health.test.yml
  hand-memory-domain-missing.test.yml
  event-db-bulkhead.test.yml
  engine-main-event-loop-lag.test.yml
  designed-cash-closed-window.test.yml
  pager-delivery-failing.test.yml
  name-and-certificate-expiry.test.yml
  monitoring-host-isolation.test.yml
  seat-operation-latency.test.yml
  table-count-follows-the-schedule.test.yml
  release-gate-daily-window.test.yml
  cash-pass-after-a-break.test.yml
  next-hand-gap.test.yml
  owner-alert-normal-states.test.yml
  engine-main-thread-full.test.yml
)
rule_test() {
  docker run --rm --network none --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 256m --cpus 1 \
    -v "$1:/work:ro" --workdir /work/tests/monitoring \
    --entrypoint /bin/promtool \
    quay.io/prometheus/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3 \
    test rules "$2" || { echo "::error::alert rule test failed: $2"; return 1; }
}
export -f rule_test
printf '%s\0' "${rule_tests[@]}" |
  xargs -0 -n 1 -P "$(nproc)" bash -c 'rule_test "$0" "$1"' "$repo_root"

# The Spin stall and human-wait rules against synthetic series (2026-11-11,
# incident f1b14fca): below, at and above the ladder envelope, recovery, the
# post-park morning, empty boards, the break and missing gauges. The fixtures
# sit beside the rules they test; scripts/ci/test-spin-alert-rules-with-fixtures.sh
# runs the same file with a checksummed local promtool.
docker run --rm --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 256m --cpus 1 \
  -v "$repo_root:/work:ro" --workdir /work/infra/monitoring \
  --entrypoint /bin/promtool \
  quay.io/prometheus/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3 \
  test rules spin-rules.test.yml

# The lost-reply alarms reach the operational inbox (2026-11-05): the shipped
# Alertmanager routes a DatabaseRepliesLost warning to codex-inbox only (no
# warning email since 2026-11-11, owner decision), and a
# DatabaseWriteRetriesExhausted critical to codex-inbox and the critical
# email. Pinned official image, no network.
route() {
  docker run --rm --network none --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 256m --cpus 1 \
    -v "$repo_root:/work:ro" --workdir /work/infra/monitoring \
    --entrypoint /bin/amtool \
    quay.io/prometheus/alertmanager@sha256:e13b6ed5cb929eeaee733479dce55e10eb3bc2e9c4586c705a4e8da41e5eacf5 \
    config routes test --config.file=alertmanager.yml "$@"
}
route --verify.receivers=codex-inbox \
  alertname=DatabaseRepliesLost severity=warning component=database
route --verify.receivers=codex-inbox,email-critical \
  alertname=DatabaseWriteRetriesExhausted severity=critical component=database \
  rpc=fn_f06_retain_hand_continuation
route --verify.receivers=codex-inbox \
  alertname=EventDbBulkheadSaturated severity=warning component=database
route --verify.receivers=codex-inbox \
  alertname=EventDbBulkheadOpen severity=warning component=database
route --verify.receivers=codex-inbox \
  alertname=EventDbBetweenHandsCallsWaiting severity=warning component=database
route --verify.receivers=codex-inbox \
  alertname=EngineCoreOutOfHeadroom severity=warning component=engine

# The Reliability Controller's own critical health alerts must reach email
# (2026-11-09): that route is the signal that does not pass through the
# controller. The inbox receives every one of them. Its warnings reach the
# inbox only (2026-11-11, owner decision: routine warnings send no email).
route --verify.receivers=codex-inbox,email-critical \
  alertname=ReliabilityControllerStale severity=critical component=reliability-controller
route --verify.receivers=codex-inbox,email-critical \
  alertname=ReliabilityControllerMetricsAbsent severity=critical component=reliability-controller
route --verify.receivers=codex-inbox,email-critical \
  alertname=ReliabilityControllerOutboxStuck severity=critical component=reliability-controller
route --verify.receivers=codex-inbox \
  alertname=ReliabilityControllerIntakeRejections severity=warning component=reliability-controller

# Representative label sets (2026-11-11): a warning cannot fall through to the
# top-level email-critical receiver, info and canary send nothing beyond the
# inbox, and a legacy page=sms label keeps its inbox webhook.
route --verify.receivers=codex-inbox alertname=HostHighCpu component=host severity=warning
route --verify.receivers=codex-inbox,null-receiver alertname=HostInfo component=host severity=info
route --verify.receivers=null-receiver alertname=MonitoringCanary severity=canary
route --verify.receivers=codex-inbox alertname=TournamentNeverStarted component=tournament severity=warning
route --verify.receivers=pager-sms,email-critical \
  alertname=ClusterPassErrors component=cluster severity=critical page=sms
route --verify.receivers=pager-sms alertname=ClusterPassSlow component=cluster severity=warning page=sms

# Policy telemetry failure is critical; a baseline warming is visible in the inbox.
route --verify.receivers=codex-inbox,email-critical \
  alertname=HorseFleetThroughputPolicyUnknown severity=critical component=monitoring
route --verify.receivers=codex-inbox \
  alertname=HorseFleetThroughputBaselineWarming severity=warning component=club-arena-engine
