# ownPublicHistoryIsAsOfItsRead: Authority For The Live Switch

**State: OFF since audit #301, 2026-12-28T21:08:51Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded yet. Bars written and hashed before the code (lane folder `plo-lead16-01BNteGa/determ21/BARS.md`, option B).

Built 2026-12-17 by PLO lead-21 worker determ21 (branch `agent/plo-lead21/determinism-inputs`).

## Why

Wave 7B (#13477, live Dec 16 7:05 PM, no switch) put a process-wide 15-minute cache (10 minutes for an empty window) in front of every Horse's own public-history read, keyed by observer, variant, format and dealt count. A worker memory created later for the same Horse (a table move to another shard, an entry rebuilt after idle or entry-bound eviction, a worker restart, a tournament speed/ante domain change) hydrates from that earlier read and from then on learns only the hands it sees itself, and the packet was stamped with the delivery time. Modelled on Dec 17 hands (01:00Z-16:00Z, Horses, shard by table hash, 20-minute idle, the TTLs and the two boots): 3,552 of 20,001 hydrations (17.8%) on 4 workers came from the cache (21.2% on 8), age p50 455 s, p90 835 s; every one missed own hands (p50 3, p90 12, max 34). No worker restart is recorded in production since Dec 16; boots clear the cache.

## What It Does

LIVE WITHOUT THE SWITCH (decision-neutral): every cache entry carries the instant of its read (the p_before cutoff) to the consumer (`HorseOwnHistoryServed`), and counters `horse_own_history_served_fresh` / `_shared_cache` / `_joined_flight`, `horse_own_history_cache_age_under_1m` / `_1_to_5m` / `_5_to_10m` / `_10_to_15m` and `horse_own_history_shared_cache_after_own_hand` reach horse_brain_telemetry. Committed hands are reported to the cache by the lane (`noteHorseOwnHandCommitted`).

ON: a cached window under which the observer has since had a hand committed (same read key) is dropped and the hydration reads the database (`horse_own_history_cache_dropped_after_own_hand`); a later joiner never joins an in-flight read that began before such a hand; the packet is stamped with the read's own instant. Read on the main thread from the delivered switch (`ownPublicHistoryAsOfReadSwitch.ts`). Per-hand receipt `own_public_history_as_of_read_decided` (before none) names the decision that hydrated with the option on.

## Evidence

Not graded. Bars (BARS.md, option B): B0 flag-off 0 differences; B1 the cache law; B2 the restart replay with opponent memory on (0 differences fresh vs hit, off and on); B3 live after ON (no hit after an own hand; database reads per hydration at most 1.30x their OFF level).

## Replay

- Replay: NOT RUN (an input completeness option: graded live on its counters after the lead switches it, bar B3)

## Tests

`server/src/services/aCacheInFrontOfAHorseDecisionInputCarriesItsReadInstant.law.test.ts` and `server/src/engine/horseDecision/ownPublicHistoryAcrossARestart.law.test.ts`.

## Off Status

- Off status: needs a test. 72h shadow watch completed 2026-12-27 20:10 CT with VERDICT=CLEAN (redecisions=24698, person=7971, disagree=0.00%, breaker=0, errors=0); switched shadow -> off at audit #301 on 2026-12-28T21:08:51Z to free the shadow slot; B3 live counter verification required before ON.
