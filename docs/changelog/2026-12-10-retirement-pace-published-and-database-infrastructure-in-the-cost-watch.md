# Retirement pace published and pinned; database infrastructure in the Cost Watch (2026-12-10)

Two items from the 2026-12-08 cost and capacity review.

## A. Horse journal retirement pacing is live at 30 minutes

- Found: the setting `horseAdaptiveJournal.minRetirementPassGapMs` is in the serving engine (registry key, compiled
  default 1000 ms, `HorseAdaptiveJournalWorker` posts it to the journal worker thread; built in #12891, carried by the
  serving release `a12559230a06`), but no runtime settings version had ever carried it, so the engine used the
  compiled 1 s pace.
- Done: published as runtime settings version 27 (version 26 plus the key at 1800000) on 2026-12-10 at 01:35
  Chicago through `fn_ca_engine_runtime_settings_publish`, after `runtime-settings-publish.ts --check`. The serving
  engine pinned version 27 to its hands from 01:36 Chicago (`ca_engine_runtime_settings_hand_use`).
- Guard (20261210133715): the publish function, and rollback through it, refuses a version that leaves the key out
  while the live one carries it, unless the note says `unpin horseAdaptiveJournal.minRetirementPassGapMs`. Version 25
  (a rollback to 23) is how a key dropped silently before.
- The Cost Watch shows the live gap every day ("Horse Journal Retirement Gap"), red below 30 minutes or when absent.
- Law: `tests/the-retirement-pace-stays-published.law.test.ts`. The gap rule itself (complete passes only, timing
  only) stays proven by `retirementPace.test.ts` and `aRetirementPaceChangesTimingOnly.law.test.ts`.

## B. Real database infrastructure figures

- Source: `operations/ops-mac/infra_metrics.py`, called last by the existing 5 minute Ops Mac heartbeat (no new
  service, no new alert channel). It reads the project's Prometheus-compatible endpoint
  (`/customer/v1/privileged/metrics`, basic auth with the service role secret from the agent credentials file) and,
  at most hourly, the Management API with the Supabase CLI login (`/billing/addons`, `/config/disk`,
  `/analytics/endpoints/usage.api-counts`).
- Storage (20261210133823): `smarter_private.infra_metric_samples` (35 days) and `infra_metric_days` (one row per
  Chicago day, stored after 02:00 Chicago the next day).
- Digest: seven new Cost Watch rows: Database CPU Busy (day average, busiest 5 minutes, waiting on disk, tier and
  cores), Database Memory Used (with swap peak), Disk Reads and Disk Writes Per Second (with peaks and provisioned
  IOPS), Database Disk Free (lowest, volume and provisioned size), Database Connections Peak, Realtime Requests.
- Not exposed to any credential this platform holds: billed realtime messages and peak realtime connections (the
  organisation usage endpoints answer "Unsupported access token" to a personal access token; the metrics endpoint
  has no realtime connection or message series), and verified billing savings (no invoice API for a token).
- Native proof: `scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py`.

Undo: see each migration's header.
