#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
# The same Prometheus release used by the monitoring stack, pinned to its
# published digest. Offline evaluation cannot deliver production alerts.
docker run --rm --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 256m --cpus 1 \
  -v "$repo_root:/work:ro" --workdir /work/tests/monitoring \
  --entrypoint /bin/promtool \
  quay.io/prometheus/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3 \
  test rules slo-no-hands.test.yml slo-stall-duration.test.yml slo-engine-availability.test.yml engine-scrape-maintenance.test.yml horse-brain-variant-silent.test.yml stats-equity-coverage-recovers.test.yml horse-decision-records-lost.test.yml horse-journal-stopped.test.yml horse-decision-refused.test.yml horse-solver-store-empty.test.yml tournament-add-on-break.test.yml tournament-frozen.test.yml stale-tournament-gauge-never-pages.test.yml old-reading-never-pages.test.yml
