/**
 * ONE EVENT'S DATABASE TROUBLE STAYS THAT EVENT'S (2026-11-18)
 *
 * What happened. Between 19:15 and 19:30 UTC one tournament (Midday Free Buy,
 * 49 to 61 tables) had its per-hand calls queue on its own advisory lock. The
 * engine reaches Postgres through PostgREST, whose pool (`db_pool`) was 40.
 * Nothing in the engine bounded how many requests one event could have open,
 * so that event held 30 to 40 backends at every moment and every other caller
 * waited for a pool slot: cash hand commits, the other eleven tournaments and
 * the players' own lobby reads. Measured at the edge for the engine's address:
 * 75 to 95 requests in flight on average against 10 to 26 when healthy,
 * `fn_f06_retain_hand_continuation` alone 22 in flight at a 800 ms median and
 * a 6.6 s p95 (110 ms and 1.1 s the five minutes before), and every table on
 * the platform slowed with it.
 *
 * The retries were not the engine hammering in a tight loop. Each call site
 * already waits before it repeats (250/750/1500 ms on the continuation write,
 * 250 ms and 1 s on a post-hand step). The defect was the missing bound: sixty
 * tables each allowed one or two open calls is a hundred open calls, and a
 * per-call backoff cannot see that.
 *
 * What this is. A bulkhead in the one place every engine request already
 * passes, the shared fetch wrapper in client.ts. A request made under a
 * tournament's data authority (dataActorContext.ts) is counted against that
 * tournament. Ordinary service work, cash tables and the maintenance client
 * carry no event and are never counted, parked or delayed here.
 *
 * THE NUMBERS ARE FRACTIONS OF THE POOL (2026-12-13)
 *
 * They were written as absolute numbers against db_pool = 100 (raised from 40
 * at 19:51 UTC on 2026-11-18). On 2026-12-13 the database moved 4XL -> 2XL and
 * the PostgREST pool went back to 40 (docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md,
 * Part 2 precondition 1), and nothing here moved with it: one event could
 * still hold 24 and all events 60 - more than the whole pool. That evening the
 * Prime Time Free Buy (43 tables, horses rebuying at 90%) queued its calls on
 * its own rebuy lane, its open requests filled the pool, and every table of
 * every tournament waited about 150 ms longer on every call for ten minutes
 * (edge p50 110 -> 260 ms, in flight 14 -> 36): incident "Unintended Delay
 * Between Hands", tournament fold, p95 +1,369 ms. So each limit is now derived
 * from DB_POOL_SIZE, and the law test refuses a DB_POOL_SIZE that differs from
 * the db_pool the runbook says production runs.
 *
 *   EVENT_DB_MAX_IN_FLIGHT = 40% of the pool (16 at 40)
 *     The most requests one event may have open. Counted engine-side, so each
 *     also carries the Ashburn -> Oregon round trip the pool never sees: the
 *     largest healthy event (Prime Time Free Buy, 43 to 46 tables, 2026-12-13
 *     02:31-02:43 UTC) held about 10 engine-side (edge 9 to 12 server-side for
 *     the whole engine). A healthy event stays under the bound and is admitted
 *     synchronously: no timer, no promise, no added delay between hands.
 *
 *   EVENT_DB_MIN_IN_FLIGHT = 6
 *     Where a troubled event's bound settles. Every call that comes back slow
 *     (EVENT_DB_SLOW_CALL_MS) or cancelled halves the bound, at most once a
 *     second, so 16 -> 8 -> 6 inside about two seconds of the first slow
 *     answer. Six is kept rather than one because a merely slow event still
 *     has to finish its hands, and one lock serialises its calls in the
 *     database whatever the engine sends.
 *
 *   ALL_EVENTS_DB_MAX_IN_FLIGHT = 60% of the pool (24 at 40)
 *     Every event together. 40% of the pool (16 at 40) is out of every
 *     tournament's reach: cash hand commits, service work and players' own
 *     reads always find a connection. When this total binds, free slots are
 *     handed round the waiting events one at a time, so a large event cannot
 *     starve a small one.
 *
 * WHAT A PARKED CALL IS. Not a new kind of wait. It is parked inside the same
 * per-attempt deadline and caller abort the request would have had on the
 * wire, and it ends the same way: `supabase_timeout`, or the caller's own
 * abort reason. Every caller already treats those as "the database blinked".
 * Before this, the same call waited the same time in PostgREST's pool queue,
 * holding a place everyone else needed.
 *
 * BACKING OFF. A call that ends in a lock timeout, a statement timeout, a
 * serialization refusal (F06_RETRY_CANONICAL_LANE is 40001), a gateway answer
 * or our own deadline keeps its slot closed for a jittered, doubling pause
 * (EVENT_DB_BACKOFF_BASE_MS up to EVENT_DB_BACKOFF_MAX_MS) before the event's
 * next parked call is let through. One good answer clears it. A healthy event
 * with a single refused call lends one of its slots for 50 to 100 ms.
 *
 * WHAT IT DOES NOT CHANGE. No request is reordered within a table: a table's
 * calls are awaited one after another by its own loop, and parked calls leave
 * in the order they arrived. No request is dropped, merged or answered here.
 * The maintenance client (the freeze's own writers, and the terminal
 * settlement doors that use its longer deadline) is exempt, so a freeze or a
 * finish is never parked behind the event's hand traffic. On shutdown the
 * bulkhead opens: parked calls are released and nothing is counted again, so
 * the final writes of a stopping engine are never held here.
 *
 * THE BOUNDS COUNT POOL CONNECTIONS, NOT ROUND TRIPS (2026-12-16)
 *
 * Every limit above is a fraction of the PostgREST pool, but until this date
 * each was compared with the engine's own in-flight count, and a call is in
 * flight from the engine for its whole round trip to the database's region.
 * Measured on serving d2f09a6f, 2026-12-17 02:20-02:56 UTC, six tournaments
 * running: 0% of 1,036,000 engine attempts answered in under 50 ms and 6%
 * in under 100 ms (mean 150 to 210 ms), while the same requests held a
 * PostgREST connection for a median of 8 to 17 ms. The engine sent about 140
 * requests a second, so about 21 were in flight at every moment by arithmetic
 * alone, against a bound of 24, while the edge measured 4 to 8 of the pool's
 * 40 connections in use by the engine. The bulkhead read an idle pool as a
 * full one: in four hours it parked 146,841 calls, 81,456 of them `high`
 * between-hands calls (4,451 for over 250 ms, 1,373 for over a second), with
 * no database trouble at all. Incident "Unintended Delay Between Hands",
 * tournament all_in_showdown, p95 +2,956 ms, 70% after a bust.
 *
 * So a call still inside the transit floor - the time a round trip takes
 * when the database does no work at all, measured from this process's own
 * answered calls (TransitFloorEstimator) - is not counted against any pool
 * fraction: it cannot be holding a connection yet. Once a call has been out
 * longer than the floor it counts exactly as before. The count of calls past
 * the floor has the same expectation as the connections actually held, so
 * the documented fractions now bound what they were written to bound.
 *
 * It fails toward the old numbers, never away from them. With no fresh
 * measurement (boot, a quiet engine) every call counts from the moment it is
 * admitted. If the database slows, every call passes the floor and is
 * counted, so the bound closes within one transit time of the first stalled
 * answer. If the engine is ever moved next to its database the floor falls
 * to nearly nothing and the bounds are the plain in-flight numbers again; no
 * constant here has to be remembered and changed. Behind it stands a hard
 * engine-side ceiling of EVENT_DB_TRANSIT_HEADROOM times each bound, which
 * no measurement can raise.
 *
 * THE ALL-EVENTS CEILING ON THE WIRE IS THE MEASURED PEAK, NOT THE POOL (2026-12-17)
 *
 * #13508 capped one event's ceiling on the wire (30) and left this one open:
 * every event together may have ALL_EVENTS_DB_MAX_ON_THE_WIRE (72) calls on
 * the wire, and the pool has 40 connections, so a database that stalls all at
 * once can be sent more tournament calls than it has connections. It was
 * measured before anybody moved it, and it stays at 72.
 *
 * Edge logs for the engine's address, 02:24-02:52 UTC on 2026-12-17 (the busy
 * night, 139 requests a second, a healthy database): requests on the wire
 * were a median of 23 to 28, a 99th percentile of 38 to 42 and a peak of 47
 * to 54, while the connections those requests held were a median of 4 to 6
 * and a 99th percentile of 16 to 22. Nearly all of them are event calls (at
 * 06:05 UTC the same edge count read 5.3 and this bulkhead's own gauge 6).
 * A ceiling at the pool would have been passed by about one request in a
 * hundred on a healthy night and parked every one of them: the incident of
 * 2026-12-16 again, for a pool that was four fifths idle.
 *
 * No admission rule can do better, because a call already sent cannot be
 * called back. Whatever was sent inside one transit time lands on a stalled
 * database whether or not the engine has noticed: 13 calls on average at 140
 * requests a second and 95 ms, and the whole peak when hands end together.
 * Keeping the calls a stall can hold under the pool means keeping the wire
 * under the pool, and the healthy wire is over it every busy minute.
 *
 * What the ceiling is for, then. When the whole database stalls the pool is
 * full at any ceiling, cash calls included; the calls past the pool (32 at
 * most) wait in PostgREST's own queue and are served in the first service
 * time after it recovers. The bounds above still close on the calls held (24,
 * then 36 for an event that is not being held) within one transit time, so
 * nothing is added to the stall after it is seen. 72 is four thirds of the
 * measured peak, and with the background sweeps' ceiling (12) it leaves the
 * engine's HTTP pool more than a database pool's worth of connections for
 * cash and service work. Lowering it parks a healthy night; raising it only
 * lengthens that queue. Either needs a new measurement, which is why the peak
 * is now on /metrics (poker_event_db_bulkhead_in_flight_peak) beside the
 * ceiling (poker_event_db_bulkhead_on_the_wire_ceiling).
 *
 * A RESTART IS NEVER THE ONLY CURE (2026-12-30, Nightly 35K)
 *
 * That night the Nightly 35K's bound sat at 6 of 16 for forty minutes with over
 * 200 calls parked while the database answered in about 100 ms, and only a
 * hard engine restart, which threw this in-memory state away, ended it. The
 * labels that held the bound down came from the callers; this file had the
 * contrary evidence all along, on its own clock, and did not look at it.
 *
 * Two rules now use it. Both read only what the bulkhead measures itself: the
 * time from the moment it let a call through to the moment the call came back.
 * A call cannot have been at the database longer than that.
 *
 *   A 'slow' label is not believed when the call was out for less than the
 *   slow mark by that clock (poker_event_db_bulkhead_disbelieved_slow_labels_total).
 *
 *   A lane that has stood below its full bound with calls parked for
 *   EVENT_DB_SELF_HEAL_AFTER_MS, while EVENT_DB_SELF_HEAL_FAST_ANSWERS of its
 *   own hand-path calls came back inside EVENT_DB_SELF_HEAL_FAST_MS and none
 *   came back slow or congested, with no slot cooling and no call still out
 *   past the slow mark, gets its full bound and clean streaks back at once
 *   (healIfFalselyThrottled; one log line, poker_event_db_bulkhead_self_heals_total).
 *   A database that is really slow or silent fails every one of those tests,
 *   so it is never healed: a lock timeout, a gateway answer or an answer out
 *   past the slow mark restarts the count and the wait.
 *
 * A LARGE EVENT'S FLOOR IS ITS SIZE (2026-12-30)
 *
 * The floor of six was measured on events of 43 to 61 tables. The Nightly 35K
 * had 83, and at six it could not record its own knockouts while the fleet
 * count read 24 of 24. An event's floor is now the square root of its live
 * table count (the weight the dispatcher already uses), never under
 * EVENT_DB_MIN_IN_FLIGHT and never over EVENT_DB_LARGE_EVENT_FLOOR_FRACTION of
 * the full bound: 6 up to 36 tables, 7 at 49, 10 at 83 to 100, 12 from 122.
 * The same number is what an event may still hold when the other events'
 * calls have reached the all-events bound (EVENT_DB_HELD_OVERFLOW). No
 * ceiling moves: the full per-event bound, the all-events bound, its
 * overflow and both ceilings on the wire are what they were.
 *
 * Limits are per engine process. Production runs one dealing process.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** PostgREST `db_pool` on the production project: 40 since the 2XL cutover of
 * 2026-12-13 (it was 100 from 2026-11-18). Must equal the db_pool named in
 * docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md; the law test reads it there. */
export const DB_POOL_SIZE = 40;
/** Healthy ceiling for one event: 40% of the pool. See the arithmetic above. */
export const EVENT_DB_MAX_IN_FLIGHT = Math.floor(DB_POOL_SIZE * 0.4);
/** Floor a troubled event's bound settles at. */
export const EVENT_DB_MIN_IN_FLIGHT = 6;
/** Every event together: 60% of the pool; the rest is out of any tournament's reach. */
export const ALL_EVENTS_DB_MAX_IN_FLIGHT = Math.floor(DB_POOL_SIZE * 0.6);
/**
 * Hard-reserved headroom for `high`-priority between-hands calls (`allocate_hand_number`,
 * `load_seats`, `begin_hand`, `insert_hole_cards`, `commit_hand`, `fn_move_tournament_player`):
 * non-high traffic (`midhand` continuations, `normal` sweeps/reads, and `serialized_rebuy`)
 * may hold at most 2/3 of the global tournament bulkhead (16 of 24 at db_pool = 40),
 * permanently reserving 8 global slots exclusively for live between-hands transitions so
 * multi-tournament bursts can never pin 24/24 and park between-hand calls (2026-12-16).
 */
export const ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * 0.67);
/**
 * Per-event non-high concurrency share: non-high calls may occupy at most 75% of an event's
 * active bound (12 of 16 healthy; 4 of 6 throttled), permanently reserving 4 healthy / 2
 * throttled slots per event exclusively for `high`-priority between-hands calls.
 */
export const EVENT_DB_NON_HIGH_FRACTION = 0.75;
/**
 * Per-event concurrency ceiling for tournament rebuy/add-on RPCs (`process_tournament_rebuy`).
 * Matches `TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY = 3` (verified by
 * `TheAddOnBreakServesTheWholeField.test.ts` to maximize throughput on the
 * per-event advisory lock while bounding human wait behind <= 2 horses) and
 * prevents rebuy storms from consuming all 16 per-event bulkhead slots and
 * starving live hand-path (`high`/`midhand`) calls (2026-12-14).
 */
export const EVENT_DB_REBUY_MAX_IN_FLIGHT = 3;
/**
 * Fleet-wide concurrency ceiling for `process_tournament_rebuy` (37.5% of the all-events
 * bulkhead, 9 of 24 at db_pool = 40), allowing three concurrent add-on breaks at full
 * 3-in-flight speed while guaranteeing at least 62.5% (15 of 24) of global bulkhead slots
 * stay open for live dealing, settlement, and action continuation calls.
 */
export const ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT = Math.max(
  EVENT_DB_REBUY_MAX_IN_FLIGHT,
  Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * 0.375)
);
/**
 * WHILE AN EVENT'S ADD-ON BREAK HOLDS ITS FIELD, ITS REBUY LANE IS EIGHT WIDE
 * (lane lead-21, 2026-12-17).
 *
 * The three-wide rebuy lane above was sized on a lock model ("about 130 ms
 * outside the event's lock, about 130 ms inside") that live traffic disproved.
 * Measured from production receipts and gateway logs, December 10 - 17:
 *
 *   - Outside the event's lock one purchase spends about 240 ms on a quiet
 *     database and about 440 ms on a busy one (engine to gateway and back,
 *     PostgREST, the function's own reads before the lock). Inside it about
 *     110 ms quiet and 208 to 374 ms busy. So the lock is kept busy only
 *     with four or more purchases in flight.
 *   - At eight in flight (to December 14 10:00 Chicago) the database nearly
 *     always had a purchase waiting: 0 to 2% of commits found it empty and the
 *     break ran at the lock's own pace (5.7 to 10.2 a second).
 *   - At three in flight (from December 14 10:00) 3 to 46% of commits in the
 *     cut-off breaks found the database empty (3 to 13% in the Nightly 35K, 18
 *     to 46% in Midway Free Buys), and the lock sat idle for 0.6 to 17 seconds
 *     of a 60-second break.
 *
 * The three-wide lane exists so a rebuy storm DURING PLAY cannot take the
 * slots the event's own hands need. While the add-on break holds the field
 * that event deals no hand, so the reason does not apply to it: the manager
 * declares the hold (`holdFieldForAddOnBreak`) for exactly the length of its
 * purchase pass, and for that event only the lane widens to this value. The
 * fleet-wide rebuy ceiling rises by the same five slots for the hold, so every
 * other event keeps the rebuy slots it had. Every other bound (the event's
 * non-high share, the reserved between-hands slots, the all-events bound) is
 * unchanged and still applies to these calls.
 */
export const EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT = 8;
/** An answer slower than this is evidence the event's lane is congested.
 * Healthy p95 across the hand-path RPCs is 150 to 1,100 ms. */
export const EVENT_DB_SLOW_CALL_MS = 2_000;
/** The bound is halved at most this often, so one wave of slow answers counts once. */
export const EVENT_DB_DECREASE_INTERVAL_MS = 1_000;
/** Time without slow/congested answers after which a throttled event steps its
 * concurrency bound back up (+2 slots per window), preventing quiet or late-stage
 * tournaments from remaining pinned below maxPerEvent for hours. */
export const EVENT_DB_HEALTHY_RECOVERY_MS = 5_000;
/** Idle window with zero in-flight, cooling, or parked calls and zero recent
 * slow/congested answers after which a throttled event resets straight to its
 * full ceiling (e.g. tournament breaks or completed events). */
export const EVENT_DB_IDLE_RESET_MS = 30_000;
/**
 * How long a lane must stand below its full bound with calls parked, and how
 * long since its last really slow or congested answer, before it may heal
 * itself. Long enough that an ordinary dip (16 -> 8 -> 6 and back inside two
 * seconds) is left to the ordinary rules; short enough that no bust waits
 * anywhere near the two minutes the stalled-bust watchdog allows.
 */
export const EVENT_DB_SELF_HEAL_AFTER_MS = 3_000;
/** An answer back inside this, on the bulkhead's own clock, is a fast answer:
 * half the slow mark, and about the healthy p95 of the hand-path RPCs. */
export const EVENT_DB_SELF_HEAL_FAST_MS = EVENT_DB_SLOW_CALL_MS / 2;
/** Fast answers, with no slow or congested one among them, that show the
 * database is answering: two full bounds' worth of the event's own calls. */
export const EVENT_DB_SELF_HEAL_FAST_ANSWERS = 2 * EVENT_DB_MAX_IN_FLIGHT;
/** A large event's floor never passes this share of the full bound (12 of 16),
 * so a really troubled event is still throttled whatever its size. */
export const EVENT_DB_LARGE_EVENT_FLOOR_FRACTION = 0.75;
/** Clear readings needed before a starved lane's clock ends, so one scrape that
 * lands between two parked calls does not restart it. Two 15-second scrapes. */
export const EVENT_DB_STARVED_CLEAR_MS = 30_000;
/** A starved lane gets its own labelled series only past this. */
export const EVENT_DB_STARVED_PUBLISH_MS = 60_000;
/** Most starved lanes that get their own labelled series at one time. */
export const EVENT_DB_STARVED_SERIES_CAP = 20;
/** First pause after a congested answer; doubles per consecutive one. */
export const EVENT_DB_BACKOFF_BASE_MS = 100;
/** Longest pause. Bounded so a recovered lane is found again within two seconds. */
export const EVENT_DB_BACKOFF_MAX_MS = 2_000;
/** Parked calls one event may hold. 61 tables with a handful of calls each is
 * far below it; past it the call is refused as a timeout at once. */
export const EVENT_DB_MAX_PARKED = 512;
/**
 * Hard engine-side ceiling, as a multiple of each pool-fraction bound, that
 * holds whatever the transit floor says: one event may never have more than
 * EVENT_DB_MAX_IN_FLIGHT * 3 requests on the wire and all events together
 * never more than ALL_EVENTS_DB_MAX_IN_FLIGHT * 3 (48 and 72 at db_pool = 40).
 * Three is the measured ratio with margin: 02:20-02:56 UTC on 2026-12-17 the
 * engine had 14.5 to 22.4 requests at the edge for 3.1 to 8.5 connections held
 * (2.6x to 7x). 1 restores the plain in-flight bounds.
 */
export const EVENT_DB_TRANSIT_HEADROOM = 3;
/**
 * Every event's calls on the wire together: 72 at db_pool = 40. Deliberately
 * above the pool, because the healthy wire is (measured peak 54 on the busy
 * night of 2026-12-16; see "THE ALL-EVENTS CEILING ON THE WIRE" above). Pinned
 * by theAllEventsWireCeilingIsTheMeasuredPeakNotThePool.law.test.ts.
 */
export const ALL_EVENTS_DB_MAX_ON_THE_WIRE = Math.floor(
  ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM
);
/**
 * ONE EVENT'S HELD CALLS DO NOT CLOSE THE OTHERS (2026-12-17).
 *
 * When an event's lane blocks, the calls it had on the wire arrive at the
 * database after the bound has closed behind them, so the event ends up with
 * more calls held than its bound: its 16, plus whatever it sent in the last
 * transit time. Measured on the merged transit rule with a 90 ms floor: a lane
 * that blocks at once holds up to 48, and at Prime Time's rate (70 to 100
 * requests a second) about 24. Either way the calls held reach the all-events
 * bound (24), and every other tournament was then refused every call, between
 * hands and mid-hand, until the blocked lane moved (6 to 15 s on 2026-12-13).
 * Before the transit rule the blocked event stopped at 16 and the others kept 8.
 *
 * So when the calls held have reached the all-events bound, an event that
 * holds fewer than EVENT_DB_MIN_IN_FLIGHT of them itself is still admitted,
 * until every event's calls together, on the wire or held, reach this
 * multiple of the all-events bound (36 at db_pool = 40: nine tenths of the
 * pool). One event's ceiling on the wire stays an event's floor below that
 * (30), so the worst a blocked event can hold still leaves another its floor. The same holds inside the non-high
 * share. It applies only while a transit floor is measured: without one the
 * bounds are the plain in-flight numbers, as before.
 */
export const EVENT_DB_HELD_OVERFLOW = 1.5;
/** Answered calls kept to measure the transit floor. */
export const EVENT_DB_TRANSIT_SAMPLE_RING = 256;
/** Fewer answered calls than this is no measurement: every call counts. */
export const EVENT_DB_TRANSIT_MIN_SAMPLES = 50;
/** No answered call for this long is no measurement either. */
export const EVENT_DB_TRANSIT_STALE_MS = 600_000;
/** The floor is the fastest decile of recent answers: calls the database
 * spent next to no time on, so what is left is the round trip itself. */
export const EVENT_DB_TRANSIT_QUANTILE = 0.1;
/** ...but never more than this multiple of the fastest answer of the last
 * five to ten minutes, so a database that slows every call (which lifts the
 * decile) cannot pass its own slowness off as distance. */
export const EVENT_DB_TRANSIT_MIN_MULTIPLE = 1.5;
/** Window of each of the two rotating fastest-answer buckets. */
export const EVENT_DB_TRANSIT_MIN_WINDOW_MS = 300_000;
/** Margin taken off the measured floor, so a call is counted slightly early. */
export const EVENT_DB_TRANSIT_SAFETY = 0.9;
/** The floor never exceeds this, whatever was measured. */
export const EVENT_DB_TRANSIT_FLOOR_MAX_MS = 250;
/** The decile is re-read from the ring at most this often. */
export const EVENT_DB_TRANSIT_RECOMPUTE_MS = 1_000;
/**
 * Maximum transit-aging credit applied for a single local event-loop stall.
 * Prevents a local V8 GC/CPU pause from falsely aging healthy in-transit calls
 * into "held" while bounding credit so a genuinely dead database still closes
 * the bulkhead once the event loop resumes.
 */
export const EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS = 5_000;
/** Maximum cumulative transit-aging credit any single permit may receive. */
export const EVENT_DB_MAX_STALL_CREDIT_PER_PERMIT_MS = 10_000;

/**
 * The time a round trip to the database takes when the database does no
 * work, measured from this process's own answered calls. `null` means there
 * is no measurement to rely on, and the bulkhead then counts every call from
 * the moment it is admitted.
 */
export class TransitFloorEstimator {
  private readonly ring = new Float64Array(EVENT_DB_TRANSIT_SAMPLE_RING);
  private filled = 0;
  private next = 0;
  private lastSampleAt = Number.NEGATIVE_INFINITY;
  private currentMin = Number.POSITIVE_INFINITY;
  private currentMinStartedAt = Number.NEGATIVE_INFINITY;
  private previousMin = Number.POSITIVE_INFINITY;
  private cachedAt = Number.NEGATIVE_INFINITY;
  private cachedDecile = Number.POSITIVE_INFINITY;

  /** One answered call: how long it was out, and when it came back. */
  record(elapsedMs: number, at: number): void {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(at)) return;
    this.ring[this.next] = elapsedMs;
    this.next = (this.next + 1) % this.ring.length;
    if (this.filled < this.ring.length) this.filled++;
    this.lastSampleAt = at;
    if (at - this.currentMinStartedAt >= EVENT_DB_TRANSIT_MIN_WINDOW_MS) {
      // A bucket nobody wrote to for a whole window says nothing about now.
      this.previousMin =
        at - this.currentMinStartedAt >= 2 * EVENT_DB_TRANSIT_MIN_WINDOW_MS
          ? Number.POSITIVE_INFINITY
          : this.currentMin;
      this.currentMin = Number.POSITIVE_INFINITY;
      this.currentMinStartedAt = at;
    }
    if (elapsedMs < this.currentMin) this.currentMin = elapsedMs;
  }

  floorMs(at: number): number | null {
    if (this.filled < EVENT_DB_TRANSIT_MIN_SAMPLES) return null;
    if (at - this.lastSampleAt >= EVENT_DB_TRANSIT_STALE_MS) return null;
    if (at - this.cachedAt >= EVENT_DB_TRANSIT_RECOMPUTE_MS || at < this.cachedAt) {
      const sorted = Array.from(this.ring.subarray(0, this.filled)).sort((a, b) => a - b);
      this.cachedDecile = sorted[Math.floor((sorted.length - 1) * EVENT_DB_TRANSIT_QUANTILE)];
      this.cachedAt = at;
    }
    const fastest = Math.min(this.currentMin, this.previousMin);
    if (!Number.isFinite(fastest)) return null;
    const measured = Math.min(this.cachedDecile, fastest * EVENT_DB_TRANSIT_MIN_MULTIPLE);
    if (!Number.isFinite(measured)) return null;
    return Math.max(0, Math.min(measured * EVENT_DB_TRANSIT_SAFETY, EVENT_DB_TRANSIT_FLOOR_MAX_MS));
  }

  sampleCount(): number {
    return this.filled;
  }
}

/**
 * Bulkhead queue tiers (incident 1e532243):
 *  - `high`: between-hands gap critical path (dealing, settlement, post-commit
 *    obligations, F06 begin/allocate/finish, seat moves, operator floor, seq 0/1)
 *  - `midhand`: in-hand F06 continuation persistence (`sequence >= 2`, ~35/sec)
 *    which does not sit on the between-hands gap; admitted strictly ahead of
 *    `normal` background sweeps but never head-of-line blocking `high`
 *  - `normal`: background tournament sweeps, rebuys, and capacity scans
 */
export type EventDbPriority = 'high' | 'midhand' | 'normal';

/**
 * Concurrency sub-lane within the event bulkhead (2026-12-14):
 *  - `general`: ordinary hand-path and read/sweep calls bounded by event/global limits
 *  - `serialized_rebuy`: every RPC whose Postgres body takes the event's change
 *    lane R(id) (see EVENT_DB_SERIALIZED_REBUY_RPCS), which serializes inside
 *    Postgres per tournament and is additionally bounded by
 *    EVENT_DB_REBUY_MAX_IN_FLIGHT and ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT so a
 *    storm of them never saturates hand slots.
 */
export type EventDbConcurrencyLane = 'general' | 'serialized_rebuy';

/**
 * EVERY CALL THAT TAKES THE EVENT'S CHANGE LANE WAITS FOR IT HERE, NOT IN THE
 * DATABASE (2026-12-18).
 *
 * In Postgres one event's rebuys, re-entries, add-ons, seat moves, busts,
 * bounty claims and collections, entry close, bounty sweep and break steps all
 * take the same key, `ca:tournament-rebuy-lane:v1:<event>` exclusively
 * (`fn_ca_share_tournament_lane_for_rebuy` / `_for_tables`), so the database
 * runs them one at a time whatever the engine sends. Until this date only
 * `process_tournament_rebuy` was bounded here. The others went out as general
 * (the move even as `high`), and once a call in transit stopped counting
 * against the pool (#13500, #13508, #13527: up to 48 calls of one event on the
 * wire) they queued inside Postgres instead. Each waiter there holds a pool
 * connection and an open transaction for as long as it waits, and the one
 * holding the lane holds T(id) shared, the event row and its named tables, so
 * the event's terminal authorities (T(id) exclusive) and the hands queued
 * behind them waited on the whole line. Being slow there also counted as
 * congestion for the event, halving its hand-path bound, which a slow call in
 * this lane does not. On
 * 2026-12-17 the Nightly 35K's 100 tables waited 959 s for T(id) and 845 s for
 * R(id) between 7 and 10 PM Chicago, against 260 s and 261 s the night before
 * with the same field, and its fold hands over budget went from 364 to 1,294.
 *
 * The database runs these calls one at a time whatever arrives, so bounding
 * them to the lane's width (three, eight while an add-on break holds the
 * field) takes no work away from it: the queue they formed moves from
 * Postgres, where it held connections and stalled hands, to here, where it
 * holds nothing. Inside the lane a call a table is waiting on (a seat move, a
 * bust or break step in a `high` scope) is served before purchases, answers
 * only to its own event's lane and not to the fleet's purchase bound, and
 * takes no non-high hand-path headroom, as it took none before.
 *
 * The set is the database's own: `an-events-change-lane-call-waits-in-the-engine.law.test.ts`
 * (tests/) derives, from the schema snapshot and every later migration,
 * each function that reaches the change lane, and fails when the engine calls
 * one that is not listed here.
 */
export const EVENT_DB_SERIALIZED_REBUY_RPCS: ReadonlySet<string> = new Set([
  'process_tournament_rebuy',
  'fn_process_tournament_horse_addons_batch',
  'fn_move_tournament_player',
  'fn_move_tournament_players_batch',
  'fn_eliminate_tournament_player_atomic',
  'fn_claim_tournament_bounty_elimination',
  'fn_collect_bounty',
  'fn_close_tournament_entry_window',
  'fn_close_tournament_addon_period',
  'fn_sweep_pending_tournament_bounties',
  'fn_f06_begin_break',
  'fn_f06_request_park',
  'fn_collect_bounty_obligation',
  'fn_seat_late_registrant',
  'fn_register_horse_for_tournament',
  'fn_register_horse_for_tournament_to_target',
  'fn_seat_horse_in_seat_first_game',
  // A borrowed Horse's entry, asked for by the Horse floor for no one event: it has no event to queue under, runs in the
  // background lane, one at a time, and waits at most 250 ms for any lock (20270102073255).
  'fn_club_horses_arrive_at_events',
  'fn_execute_tournament_terminal_request',
  'fn_execute_capped_satellite_terminal_request',
  'fn_settle_satellite_qualifiers',
  'fn_settle_satellite_tournament',
]);

/**
 * Purchases and entries in the change lane (2026-12-18). They are what the
 * fleet-wide lane bound exists for, so they never ride a `high` scope past it:
 * inside the lane only a call a table is waiting on (a move, a bust, a break
 * step) may be `high`.
 */
export const EVENT_DB_LANE_PURCHASE_RPCS: ReadonlySet<string> = new Set([
  'process_tournament_rebuy',
  'fn_process_tournament_horse_addons_batch',
  'fn_register_horse_for_tournament',
  'fn_register_horse_for_tournament_to_target',
  'fn_seat_horse_in_seat_first_game',
  'fn_club_horses_arrive_at_events',
]);

/** The priority one event-scoped request is admitted with. */
export function eventDbAdmissionPriority(
  input: string | URL | Request,
  override: EventDbPriority | undefined
): EventDbPriority {
  const requested = override ?? classifyEventDbPriority(input);
  if (requested !== 'high') return requested;
  const rpcName = eventDbRpcName(input);
  return rpcName !== null && EVENT_DB_LANE_PURCHASE_RPCS.has(rpcName) ? 'normal' : requested;
}

function eventDbRpcName(input: string | URL | Request): string | null {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : String(input);
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://localhost').pathname;
  } catch {
    return null;
  }
  const prefix = '/rest/v1/rpc/';
  if (!pathname.startsWith(prefix)) return null;
  return pathname.slice(prefix.length).replace(/\/+$/, '');
}

const eventDbPriorityOverride = new AsyncLocalStorage<EventDbPriority>();

/**
 * Run an async boundary (such as a parked gap-balance source's door/board reads)
 * under an explicit bulkhead priority override so its table/seat SELECTs jump
 * ahead of background sweep/rebuy traffic in the same tournament bulkhead.
 */
export function runWithEventDbPriority<T>(
  priority: EventDbPriority,
  fn: () => PromiseLike<T>
): Promise<T> {
  // PostgREST builders start their fetch when consumed. Resolve inside the
  // scope so admission sees this priority even when the caller awaits later
  // in a sweep. Return one promise so observing it twice sends only one call.
  return eventDbPriorityOverride.run(priority, () => Promise.resolve(fn()));
}

/** Active AsyncLocalStorage priority override, if any. */
export function getEventDbPriorityOverride(): EventDbPriority | undefined {
  return eventDbPriorityOverride.getStore();
}

/** Maximum consecutive high-priority admissions while normal callers are waiting,
 * preventing starvation of background balance/sweep reads under heavy hand load. */
export const EVENT_DB_HIGH_PRIORITY_BURST_LIMIT = 4;

/**
 * Maximum consecutive high-priority admissions on an event whose `nonHighInFlight === 0`
 * while `midhand` continuation writes are waiting with no `normal`/`rebuy` waiters.
 * When `nonHighInFlight > 0` (the event already holds active `midhand` DB slots),
 * between-hands `high` calls never yield to `midhand` and never drop from fleet rank 0.
 */
export const EVENT_DB_HIGH_OVER_MIDHAND_BURST_LIMIT = 16;

/**
 * Hand-lifecycle and atomic seat-move RPCs that sit directly on the live
 * between-hands critical path. When a large tournament's bulkhead queue is
 * contended by multi-page sweep/balance scans or rebuy traffic, admitting
 * these ahead of normal background queries (with bounded anti-starvation)
 * eliminates head-of-line delay between hands without weakening any pool cap
 * (incident 1e532243).
 */
export const EVENT_DB_HIGH_PRIORITY_RPCS: ReadonlySet<string> = new Set([
  // F06 hand-dealing permit & continuation lifecycle
  'fn_f06_allocate_hand_number',
  'fn_f06_allocate_hand_numbers_batch',
  'fn_f06_hand_number_state',
  'fn_f06_allocate_original_intent',
  'fn_f06_begin_hand',
  'fn_f06_begin_and_retain_hand',
  'fn_f06_begin_hand_with_intent',
  'fn_f06_retain_hand_continuation',
  'fn_f06_claim_hand_continuation',
  'fn_f06_claim_legacy_river_continuation',
  'fn_f06_finish_hand',
  'fn_f06_finish_original_no_start',
  'fn_f06_cancel_prepared_hand',
  'fn_f06_cancel_retained_prepared_hand',
  // Dealing, hand number, time-bank, operator-floor & pre-deal add-on boundaries
  'fn_next_hand_number',
  'fn_time_bank_allowance_v2',
  'fn_time_bank_allowance',
  'fn_consume_time_bank',
  'fn_ca_operator_floor_state',
  'fn_ca_resolve_unbound_pending_addons',
  'fn_cash_seat_moves_pending',
  'fn_nit_status',
  'fn_nit_enforce',
  'fn_cash_hourly_table_close',
  'fn_cash_hourly_table_withdraw',
  'fn_cash_hourly_table_drain_candidate',
  'fn_horse_fund_from_treasury',
  'atomic_table_addon',
  'insert_hole_cards',
  // Post-commit obligations on the live hand boundary
  'fn_ca_process_hand_post_commit_obligations',
  'fn_ca_hand_post_commit_with_f06_receipt',
  // Atomic tournament seat move (unparks fenced gap-balance source tables)
  'fn_move_tournament_player',
  'fn_move_tournament_players_batch',
  // Immediate rebuy decline (unblocks player elimination without queueing behind rebuy storms)
  'fn_decline_tournament_rebuy',
  // The blind level of the whole field: one call per level per event, and the
  // deadline every player is playing against. At `normal` it waited behind
  // the event's sweeps and reloads and timed out there, so a due level was
  // not published at all (Nightly 35K, 2026-12-30).
  'fn_publish_tournament_blind_level',
  // F06 20-second orphan-claim custody admission, mixed transfer & abandoned-generation doors
  'fn_f06_assert_drained_manager_custody',
  'fn_f06_prepare_mixed_manager_custody',
  'fn_f06_admit_mixed_manager_custody',
  'fn_f06_dispose_dead_origin_originals',
  'fn_f06_find_mixed_manager_custody',
  'fn_f06_mixed_custody_intent',
  'fn_f06_complete_mixed_manager_custody',
  'fn_f06_abort_abandoned_generation',
  // Non-change-lane tournament bounty-marker, final-two & F06 table-break / movement doors
  // (change-lane doors fn_eliminate_tournament_player_atomic / fn_claim_tournament_bounty_elimination
  // / fn_collect_bounty* stay 'normal' outside an active bust sweep and elevate via
  // runWithEventDbPriority('high', ...); background fn_f06_discover_breaks stays 'normal')
  'fn_bounty_obligation_has_complete_marker',
  'fn_ca_bounty_only_pko_final_two',
  'fn_f06_admit_parked_movement',
  'fn_close_empty_tournament_table',
  'fn_f06_break_state',
  'fn_f06_close_break',
  'fn_f06_claim_custody',
  'fn_f06_ack_cleanup',
  'fn_f06_amend_attempt',
  'fn_f06_table_state',
  'fn_f06_continue_no_start_last_table',
  'fn_f06_withdraw_unplaceable_park',
  'fn_f06_withdraw_unproven_movement_park',
  // Balancer board read, final-table transition, add-on close, and H4H recording
  // doors called while tables are parked on a tournament boundary (2027-01-01, Nightly 35K)
  'fn_ca_read_tournament_balancer_board',
  'fn_ack_final_table_announcement',
  'fn_claim_final_table_transition',
  'fn_read_final_table_transition',
  'fn_close_tournament_addon_period',
  'fn_ca_note_hand_for_hand',
]);

/**
 * Detached crash-recovery snapshot RPCs that fire during live play via
 * `detachTableWork('flushSnapshot', ...)` and are not awaited on the
 * between-hands gap. Routing them to the `'midhand'` bulkhead tier keeps them
 * ahead of `'normal'` background scans without head-of-line blocking `'high'`
 * between-hands boundary RPCs (`load_seats`, `fn_f06_begin_hand`,
 * `insert_hole_cards`, `fn_move_tournament_player`) (incident 5dce66d5).
 */
export const EVENT_DB_MIDHAND_PRIORITY_RPCS: ReadonlySet<string> = new Set([
  'save_hand_state_snapshot',
  'complete_hand_snapshot',
]);

/**
 * Hand-submission / hand-settlement RPC prefixes classified as high priority
 * without quoting hand-writing door names in a non-caller module (keeping
 * `aHandNamesTheEngineBuildThatDealtIt.law.test.ts` door discovery exact).
 */
export const EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES: readonly string[] = [
  'fn_ca_commit_hand_',
  'fn_ca_retain_hand_',
  'fn_ca_resume_hand_',
];

/**
 * Tournament & dealing RPCs that are intentionally `normal` bulkhead priority
 * (background sweeps, one-time launch/recovery steps, purchase-lane calls,
 * mystery-bounty setup, prize-guarantee reconciliation, and operator-abort
 * boundaries — none of which sit on a live dealing or table-parking critical
 * path). Pinned exhaustively against `ServerTableEngineDealing.ts`,
 * `TournamentManager.ts`, and `TournamentManagerBase.ts` by
 * `everyTournamentAndDealingRpcHasExplicitPriority.law.test.ts`.
 */
export const EVENT_DB_KNOWN_NORMAL_RPCS: ReadonlySet<string> = new Set([
  // Background late-registration table capacity expansion & ack
  'fn_ack_tournament_capacity_tables',
  'fn_ensure_late_registration_capacity',
  'fn_ensure_late_registration_capacity_batch',
  // Add-on fee pre-warming, horse add-on ordering & purchase-lane RPCs
  'fn_ca_ready_tournament_addon_fees',
  'fn_ca_order_tournament_horse_addons',
  'fn_process_tournament_horse_addons_batch',
  'process_tournament_rebuy',
  // Background entry-window close, reprice, late-reg seating & prize guarantee
  'fn_close_tournament_entry_window',
  'fn_complete_tournament_entry_reprice',
  'fn_seat_late_registrant',
  'fn_apply_prize_guarantee',
  // Background mystery-bounty inventory setup & sealing
  'fn_mystery_bounty_unrecorded_head_cents',
  'fn_mystery_bounty_seed',
  'fn_mystery_bounty_seal',
  // One-time tournament launch, spin draw & startup recovery proofs
  'fn_begin_tournament_launch_atomic',
  'fn_complete_tournament_launch_atomic',
  'fn_poker_diamond_spin_draw_proof',
  'fn_prove_played_launch_recovery',
  'fn_prove_played_spin_launch_recovery',
  'fn_spin_draw_and_settle_atomic',
  // Operator tournament abort stop-state & boundary acknowledgement
  'fn_ca_tournament_abort_stop_state',
  'fn_ca_cancel_tournament_abort_unsettled_hand',
  'fn_ca_ack_tournament_abort_boundary',
]);

/** Classify a Supabase fetch target into bulkhead priority. */
export function classifyEventDbPriority(input: string | URL | Request): EventDbPriority {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : String(input);
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://localhost').pathname;
  } catch {
    return 'normal';
  }
  const prefix = '/rest/v1/rpc/';
  if (!pathname.startsWith(prefix)) return 'normal';
  const rpcName = pathname.slice(prefix.length).replace(/\/+$/, '');
  if (EVENT_DB_HIGH_PRIORITY_RPCS.has(rpcName)) return 'high';
  for (const rpcPrefix of EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES) {
    if (rpcName.startsWith(rpcPrefix)) return 'high';
  }
  if (EVENT_DB_MIDHAND_PRIORITY_RPCS.has(rpcName)) return 'midhand';
  return 'normal';
}

/** Classify a Supabase fetch target into its bulkhead concurrency sub-lane. */
export function classifyEventDbConcurrencyLane(
  input: string | URL | Request
): EventDbConcurrencyLane {
  const rpcName = eventDbRpcName(input);
  return rpcName !== null && EVENT_DB_SERIALIZED_REBUY_RPCS.has(rpcName)
    ? 'serialized_rebuy'
    : 'general';
}

export type EventDbOutcome =
  /** Answered in good time. */
  | 'ok'
  /** Answered, but slower than EVENT_DB_SLOW_CALL_MS. */
  | 'slow'
  /** Lock/statement timeout, serialization refusal, gateway answer, deadline. */
  | 'congested'
  /** Says nothing about the lane: a deterministic refusal, a cancelled caller. */
  | 'neutral';

export interface EventDbPermit {
  readonly key: string | null;
  readonly lane?: EventDbConcurrencyLane;
  readonly priority?: EventDbPriority;
  released: boolean;
  /** When the call was let through (bulkhead clock). Set by the bulkhead. */
  admittedAt?: number;
  /**
   * Effective admission timestamp for transit-floor aging only. Starts equal
   * to `admittedAt` and is advanced by bounded local event-loop stall credits
   * (`recordEventLoopStall`) without mutating `admittedAt`, so latency and
   * `TransitFloorEstimator` measurements remain exact.
   */
  transitAdmittedAt?: number;
  /** Cumulative local event-loop stall credit applied to `transitAdmittedAt`. */
  transitStallCreditMs?: number;
}

interface Waiter {
  readonly permit: EventDbPermit;
  readonly resolve: (permit: EventDbPermit) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
  /** `high` inside the change lane marks a call a table is waiting on. */
  readonly priority: EventDbPriority;
  readonly lane: EventDbConcurrencyLane;
  readonly enqueuedAt: number;
  onAbort: (() => void) | undefined;
}

/** Histogram buckets (ms) for bulkhead queue wait latency by priority. */
export const EVENT_DB_QUEUE_WAIT_BUCKETS_MS: readonly number[] = [
  5, 10, 25, 50, 100, 250, 500, 1_000, 2_000, 5_000,
];

interface WaitHistogram {
  readonly buckets: number[];
  count: number;
  sum: number;
}

interface EventState {
  readonly key: string;
  inFlight: number;
  nonHighInFlight: number;
  rebuyInFlight: number;
  /** True while this event's add-on break holds its field (see holdFieldForAddOnBreak). */
  fieldHeld: boolean;
  /** In-flight calls still inside the transit floor (see refreshTransit). */
  inTransit: number;
  /** The non-high share of `inTransit`. */
  nonHighInTransit: number;
  /** Slots held closed by a backoff pause (`highCooling + nonHighCooling`). */
  cooling: number;
  /** `high`-priority slots cooling after a `high` failure. */
  highCooling: number;
  /** Non-`high` (`normal`/`midhand`/`serialized_rebuy`) slots cooling. */
  nonHighCooling: number;
  /** Consecutive `high`-priority slow/congested outcomes since last `high` ok/recovery. */
  highTroubleStreak: number;
  limit: number;
  goodSinceIncrease: number;
  lastDecreaseAt: number;
  lastCongestionOrSlowAt: number;
  /** Admitted calls not yet back, oldest first (see healIfFalselyThrottled). */
  readonly out: Set<EventDbPermit>;
  /** Since when the lane has stood below its full bound with calls parked; NaN when it does not. */
  starvedSince: number;
  /** Hand-path answers back inside EVENT_DB_SELF_HEAL_FAST_MS since the last slow or congested one. */
  fastAnswersSinceTrouble: number;
  /** The last hand-path answer that was really slow or congested. */
  lastRealTroubleAt: number;
  congestedStreak: number;
  /** Consecutive congested answers on the purchase lane; paces that lane's own pause only. */
  rebuyCongestedStreak: number;
  slowStreak: number;
  lastLoggedAt: number;
  consecutiveHighServed: number;
  consecutiveHighOverMidhand: number;
  consecutiveMidhandServed: number;
  /**
   * `high` calls let through while a parked non-high call was kept out only by
   * this event's own occupancy (see nonHighKeptOutByOccupancy). Reset by every
   * `normal` admission.
   */
  highServedPastKeptOutNonHigh: number;
  readonly highQueue: Waiter[];
  readonly midhandQueue: Waiter[];
  readonly normalQueue: Waiter[];
  readonly rebuyQueue: Waiter[];
  readonly coolingTimers: Set<ReturnType<typeof setTimeout>>;
}

export interface EventDbBulkheadSnapshot {
  open: boolean;
  totalInFlight: number;
  nonHighInFlight: number;
  parkedTotal: number;
  parkTimeoutsTotal: number;
  refusedFullTotal: number;
  /** Current parked calls split by priority tier and rebuy lane for /health diagnostics. */
  parkedByPriority: { high: number; midhand: number; normal: number; rebuy: number };
  /** The full per-event bound; an event whose `limit` is below it is throttled. */
  maxPerEvent: number;
  /** The bound on every event together. */
  maxAllEvents: number;
  /** Non-high fleet ceiling (the remaining `maxAllEvents - maxAllEventsNonHigh` slots are reserved exclusively for `high`). */
  maxAllEventsNonHigh: number;
  /** Hard engine-side ceiling on every event together (maxAllEvents x transit headroom). */
  maxAllEventsOnTheWire: number;
  /** Non-high fleet ceiling on the wire (capped by held-overflow once transit floor is measured). */
  maxAllEventsNonHighOnTheWire: number;
  /** Effective fleet on-the-wire ceiling right now (maxAllEvents before transit floor is measured; maxAllEventsOnTheWire once measured). */
  effectiveAllEventsOnTheWireCeiling: number;
  /** Effective single-event on-the-wire ceiling right now (maxPerEvent before transit floor is measured; held-overflow-bounded eventOnTheWireCeiling once measured). */
  effectivePerEventOnTheWireCeiling: number;
  /** Measured transit floor in ms; null when there is no measurement and every call counts. */
  transitFloorMs: number | null;
  /** In-flight calls still inside the transit floor: not counted against the pool fractions. */
  inTransit: number;
  /** Most calls on the wire at one moment since this process started. */
  peakInFlight: number;
  events: Array<{ key: string; inFlight: number; cooling: number; limit: number; parked: number }>;
}

export interface EventDbBulkheadOptions {
  maxPerEvent?: number;
  minPerEvent?: number;
  maxAllEvents?: number;
  maxAllEventsNonHigh?: number;
  nonHighPerEventFraction?: number;
  maxRebuyPerEvent?: number;
  maxAllEventsRebuy?: number;
  /** Rebuy lane of an event whose add-on break holds its field. */
  heldFieldRebuyPerEvent?: number;
  maxParked?: number;
  /** Hard ceiling multiple; 1 restores the plain in-flight bounds. */
  transitHeadroom?: number;
  now?: () => number;
  random?: () => number;
  log?: (line: string) => void;
}

const PASS_THROUGH: EventDbPermit = Object.freeze({ key: null, released: true });
const LOG_INTERVAL_MS = 10_000;
const IDLE_SWEEP_THRESHOLD = 1_024;

/** PostgREST error codes that mean "the lane was busy", not "the work is wrong". */
export function isCongestionSqlstate(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  return (
    code === '57014' ||
    code === '55P03' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'PGRST001' ||
    code === 'PGRST002' ||
    code === 'PGRST003' ||
    code.startsWith('53') ||
    code.startsWith('08')
  );
}

/**
 * Expected fast 55P03 per-player advisory-lock refusal inside serialized_rebuy
 * (`process_tournament_rebuy` raises `TOURNAMENT_PURCHASE_PLAYER_BUSY` when a
 * player's wallet/bounty key is briefly busy and retries in place). Unlike a
 * genuine lock timeout on the hand path, this is intentional per-player
 * contention inside an already-bounded lane and must never halve the whole
 * tournament's hand-path bulkhead or cool live hand slots.
 */
export function isExpectedRebuyPlayerBusy(
  code: unknown,
  message: unknown,
  lane?: EventDbConcurrencyLane
): boolean {
  return (
    lane === 'serialized_rebuy' &&
    code === '55P03' &&
    typeof message === 'string' &&
    message.includes('TOURNAMENT_PURCHASE_PLAYER_BUSY')
  );
}

export class EventDatabaseBulkhead {
  private readonly maxPerEvent: number;
  private readonly minPerEvent: number;
  private readonly maxAllEvents: number;
  private readonly maxAllEventsNonHigh: number;
  private readonly nonHighPerEventFraction: number;
  private readonly maxRebuyPerEvent: number;
  private readonly maxAllEventsRebuy: number;
  private readonly heldFieldRebuyPerEvent: number;
  private readonly maxParked: number;
  private readonly transitHeadroom: number;
  private readonly transit = new TransitFloorEstimator();
  /** Admitted permits, oldest first, that may still be inside the transit floor. */
  private recentAdmissions: EventDbPermit[] = [];
  /** Events whose in-transit counters the last refresh wrote. */
  private transitStates: EventState[] = [];
  private totalInTransit = 0;
  private totalNonHighInTransit = 0;
  private transitFloorNow: number | null = null;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  private readonly events = new Map<string, EventState>();
  /** Lanes throttled with calls parked, and since when; see observeStarvedLanes. */
  private readonly starvedLanes = new Map<string, { since: number; lastStarvedAt: number }>();
  /** Events with a parked call, in the order they are next owed a slot. */
  private readonly waiting = new Set<string>();
  private totalInFlight = 0;
  private totalNonHighInFlight = 0;
  private totalRebuyInFlight = 0;
  private totalNonHighCooling = 0;
  /** Active managed table count per tournament event (`sqrt(activeTables)` fairness + headroom borrowing). */
  private readonly activeTablesByEvent = new Map<string, number>();
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Events whose add-on break holds the field, with the number of open holds. */
  private readonly heldFields = new Map<string, number>();
  /** Most calls on the wire at one moment since this process started. */
  private peakInFlight = 0;
  /** Fleet-wide anti-starvation counter so continuous midhand traffic across other
   *  tournaments cannot starve a tournament's normal sweep/rebuy-window reads. */
  private globalConsecutiveMidhandServed = 0;
  private open = false;
  private parkedTotal = 0;
  private parkTimeoutsTotal = 0;
  private refusedFullTotal = 0;
  private selfHealsTotal = 0;
  private disbelievedSlowLabelsTotal = 0;
  private readonly waitByPriority: Record<EventDbPriority, WaitHistogram> = {
    high: { buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 },
    midhand: {
      buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0),
      count: 0,
      sum: 0,
    },
    normal: { buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 },
  };

  constructor(options: EventDbBulkheadOptions = {}) {
    this.maxPerEvent = options.maxPerEvent ?? EVENT_DB_MAX_IN_FLIGHT;
    this.minPerEvent = Math.min(options.minPerEvent ?? EVENT_DB_MIN_IN_FLIGHT, this.maxPerEvent);
    this.maxAllEvents = options.maxAllEvents ?? ALL_EVENTS_DB_MAX_IN_FLIGHT;
    this.nonHighPerEventFraction = options.nonHighPerEventFraction ?? EVENT_DB_NON_HIGH_FRACTION;
    this.maxAllEventsNonHigh = Math.min(
      options.maxAllEventsNonHigh ??
        (this.maxAllEvents >= 6 ? Math.floor(this.maxAllEvents * 0.67) : this.maxAllEvents),
      this.maxAllEvents
    );
    this.maxRebuyPerEvent = Math.min(
      options.maxRebuyPerEvent ?? EVENT_DB_REBUY_MAX_IN_FLIGHT,
      this.maxPerEvent
    );
    this.maxAllEventsRebuy = Math.min(
      options.maxAllEventsRebuy ??
        Math.max(this.maxRebuyPerEvent, Math.floor(this.maxAllEvents * 0.375)),
      this.maxAllEvents
    );
    this.heldFieldRebuyPerEvent = Math.min(
      options.heldFieldRebuyPerEvent ?? EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT,
      this.maxPerEvent
    );
    this.maxParked = options.maxParked ?? EVENT_DB_MAX_PARKED;
    this.transitHeadroom = Math.max(1, options.transitHeadroom ?? EVENT_DB_TRANSIT_HEADROOM);
    this.now = options.now ?? (() => performance.now());
    this.random = options.random ?? Math.random;
    this.log = options.log ?? ((line) => console.warn(line));
  }

  /**
   * Declare that `key`'s add-on break holds its field: until the returned
   * function is called, that event's `process_tournament_rebuy` lane is
   * EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT wide instead of
   * EVENT_DB_REBUY_MAX_IN_FLIGHT (the measurements are at the constant). Holds
   * nest; the release is idempotent. Purchases already in flight when the
   * hold ends finish normally, and no new one is admitted past the ordinary
   * lane.
   */
  holdFieldForAddOnBreak(key: string): () => void {
    this.heldFields.set(key, (this.heldFields.get(key) ?? 0) + 1);
    const state = this.events.get(key);
    if (state) state.fieldHeld = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.heldFields.get(key) ?? 1) - 1;
      if (left > 0) {
        this.heldFields.set(key, left);
        return;
      }
      this.heldFields.delete(key);
      const current = this.events.get(key);
      if (current) current.fieldHeld = false;
    };
  }

  /**
   * Register the live managed table count for `eventId` so fleet dispatch weights
   * `fairInFlight` by `sqrt(activeTables)` and large healthy events (`activeTables > maxPerEvent`)
   * can borrow unused global `high` headroom while preserving `>= minPerEvent` global slots
   * for sibling tournaments. Passing `<= 0` clears the registration.
   */
  setEventActiveTables(eventId: string, activeTables: number): void {
    const key = String(eventId ?? '').trim();
    if (!key) return;
    const normalized = Number.isFinite(activeTables) ? Math.floor(activeTables) : 0;
    if (normalized <= 0) {
      this.activeTablesByEvent.delete(key);
    } else {
      this.activeTablesByEvent.set(key, normalized);
      // An event that grew past its old floor is not left under its new one.
      const state = this.events.get(key);
      if (state && state.limit < this.floorFor(key)) state.limit = this.floorFor(key);
    }
    if (this.waiting.size > 0 && !this.open) {
      this.pump();
    }
  }

  getEventActiveTables(eventId: string): number {
    return this.activeTablesByEvent.get(String(eventId ?? '').trim()) ?? 1;
  }

  /**
   * Take a slot for one request of `key`'s event.
   *
   * Under the bound this returns the permit itself, synchronously: the healthy
   * path gains no promise and no timer. Otherwise the call is parked until a
   * slot frees, `signal` aborts (rejecting with the signal's own reason), or
   * the bulkhead opens for shutdown.
   */
  acquire(
    key: string,
    signal?: AbortSignal,
    priority: EventDbPriority = 'normal',
    lane: EventDbConcurrencyLane = 'general'
  ): EventDbPermit | Promise<EventDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    let found = this.events.get(key);
    if (!found) {
      if (this.events.size >= IDLE_SWEEP_THRESHOLD) this.sweepIdle();
      found = {
        key,
        inFlight: 0,
        nonHighInFlight: 0,
        rebuyInFlight: 0,
        fieldHeld: this.heldFields.has(key),
        inTransit: 0,
        nonHighInTransit: 0,
        cooling: 0,
        highCooling: 0,
        nonHighCooling: 0,
        highTroubleStreak: 0,
        limit: this.maxPerEvent,
        goodSinceIncrease: 0,
        lastDecreaseAt: Number.NEGATIVE_INFINITY,
        lastCongestionOrSlowAt: Number.NEGATIVE_INFINITY,
        out: new Set(),
        starvedSince: Number.NaN,
        fastAnswersSinceTrouble: 0,
        lastRealTroubleAt: Number.NEGATIVE_INFINITY,
        congestedStreak: 0,
        rebuyCongestedStreak: 0,
        slowStreak: 0,
        lastLoggedAt: Number.NEGATIVE_INFINITY,
        consecutiveHighServed: 0,
        consecutiveHighOverMidhand: 0,
        consecutiveMidhandServed: 0,
        highServedPastKeptOutNonHigh: 0,
        highQueue: [],
        midhandQueue: [],
        normalQueue: [],
        rebuyQueue: [],
        coolingTimers: new Set(),
      };
      this.events.set(key, found);
    }
    const state = found;
    if (this.recoverLimitOnTime(key, state, this.now()) && this.waiting.size > 0) {
      this.pump();
    }
    this.refreshTransit();
    const isRebuy = lane === 'serialized_rebuy';
    // Inside the change lane a call a table is waiting on (a seat move, a bust)
    // keeps `high`: it still counts against the lane's own bounds, never against
    // the non-high hand-path headroom it never used, and goes ahead of purchases.
    const effectivePriority: EventDbPriority = isRebuy && priority !== 'high' ? 'normal' : priority;
    const isHigh = effectivePriority === 'high';
    const permit: EventDbPermit = { key, lane, priority: effectivePriority, released: false };
    // The per-event bound is the database's own one-at-a-time lane; the fleet
    // bound protects the pool from a purchase storm. A call a table is waiting
    // on answers only to its own event's lane, never to purchases elsewhere.
    const rebuyRoom =
      !isRebuy ||
      (state.rebuyInFlight < this.rebuyLimitFor(state) &&
        (isHigh || this.totalRebuyInFlight < this.allEventsRebuyLimit()));
    const nonHighRoom = isHigh || this.canAdmitNonHigh(state);
    // Parked serialized rebuys waiting on their own per-event/global rebuy cap
    // must NEVER force fast general calls to park, and parked non-high calls
    // waiting on the non-high headroom cap must NEVER force `high` between-hands
    // calls to park while reserved `high` slots are open.
    const blockingParked = isRebuy
      ? isHigh
        ? this.parkedTableWaitedLaneCalls(state)
        : this.parkedCount(state)
      : isHigh
        ? state.highQueue.length
        : this.generalParkedCount(state);
    if (
      blockingParked === 0 &&
      rebuyRoom &&
      nonHighRoom &&
      (isHigh
        ? this.highMayBeAdmitted(state)
        : this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false))
    ) {
      this.stampAdmission(permit);
      if (isHigh) {
        if (this.nonHighKeptOutByOccupancy(state)) state.highServedPastKeptOutNonHigh++;
      } else if (effectivePriority === 'normal') {
        state.highServedPastKeptOutNonHigh = 0;
      }
      state.inFlight++;
      this.totalInFlight++;
      if (!isHigh) {
        state.nonHighInFlight++;
        this.totalNonHighInFlight++;
      }
      if (isRebuy) {
        state.rebuyInFlight++;
        if (!isHigh) this.totalRebuyInFlight++;
      }
      state.consecutiveHighServed = 0;
      state.consecutiveHighOverMidhand = 0;
      state.consecutiveMidhandServed = 0;
      return permit;
    }
    if (this.parkedCount(state) >= this.maxParked) {
      this.refusedFullTotal++;
      this.note(key, state, 'refused a call: its parked queue is full');
      // Same shape as the deadline every caller already handles as transient.
      throw new Error('supabase_timeout');
    }
    this.parkedTotal++;
    const targetQueue = isRebuy
      ? state.rebuyQueue
      : priority === 'high'
        ? state.highQueue
        : priority === 'midhand'
          ? state.midhandQueue
          : state.normalQueue;
    const enqueuedAt = this.now();
    return new Promise<EventDbPermit>((resolve, reject) => {
      const waiter: Waiter = {
        permit,
        resolve,
        reject,
        signal,
        priority: effectivePriority,
        lane,
        enqueuedAt,
        onAbort: undefined,
      };
      if (signal) {
        waiter.onAbort = () => {
          const at = targetQueue.indexOf(waiter);
          if (at < 0) return;
          targetQueue.splice(at, 1);
          if (this.parkedCount(state) === 0) this.waiting.delete(key);
          permit.released = true;
          this.parkTimeoutsTotal++;
          this.forgetIfIdle(key, state);
          this.syncRecoveryTimer();
          reject(signal.reason);
          // A `high` call held for this one (highMayBeAdmitted) is owed
          // nothing once it has left: let it through now, not at the next reply.
          if (this.waiting.size > 0 && !this.open) this.pump();
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      if (isRebuy && isHigh) {
        // A seat move or bust a table is waiting on goes ahead of purchases,
        // behind earlier calls of its own kind (arrival order among them).
        let at = 0;
        while (at < targetQueue.length && targetQueue[at].priority === 'high') at++;
        targetQueue.splice(at, 0, waiter);
      } else {
        targetQueue.push(waiter);
      }
      this.waiting.add(key);
      this.observeStarved(state, enqueuedAt);
      this.syncRecoveryTimer();
      this.note(key, state, 'is parking calls');
    });
  }

  /** Give the slot back and say how the request ended. Idempotent per permit. */
  release(permit: EventDbPermit, reported: EventDbOutcome): void {
    if (permit.released || permit.key === null) return;
    permit.released = true;
    const key = permit.key;
    const state = this.events.get(key);
    if (!state) return;
    state.out.delete(permit);
    // How long the call was out by this bulkhead's own clock. It was let
    // through before it was sent, so the database never had it for longer.
    const outMs = permit.admittedAt === undefined ? null : this.now() - permit.admittedAt;
    let outcome = reported;
    if (reported === 'slow' && outMs !== null && outMs < EVENT_DB_SLOW_CALL_MS && !this.open) {
      outcome = 'neutral';
      this.disbelievedSlowLabelsTotal++;
    }
    state.inFlight = Math.max(0, state.inFlight - 1);
    this.totalInFlight = Math.max(0, this.totalInFlight - 1);
    if (permit.priority !== 'high') {
      state.nonHighInFlight = Math.max(0, state.nonHighInFlight - 1);
      this.totalNonHighInFlight = Math.max(0, this.totalNonHighInFlight - 1);
    }
    if (permit.lane === 'serialized_rebuy') {
      state.rebuyInFlight = Math.max(0, state.rebuyInFlight - 1);
      if (permit.priority !== 'high') {
        this.totalRebuyInFlight = Math.max(0, this.totalRebuyInFlight - 1);
      }
    }
    if (this.open) return;

    if (outcome === 'ok' && permit.admittedAt !== undefined) {
      const answeredAt = this.now();
      this.transit.record(answeredAt - permit.admittedAt, answeredAt);
    }
    if (outcome === 'ok') {
      state.congestedStreak = 0;
      state.rebuyCongestedStreak = 0;
      state.slowStreak = 0;
      if (permit.priority === 'high') {
        state.highTroubleStreak = 0;
      }
      this.recoverLimitOnTime(key, state, this.now());
      const increaseThreshold = Math.max(2, Math.ceil(state.limit / 2));
      if (state.limit < this.maxPerEvent && ++state.goodSinceIncrease >= increaseThreshold) {
        state.goodSinceIncrease = 0;
        state.limit++;
        if (state.limit === this.maxPerEvent) {
          state.highTroubleStreak = 0;
          state.lastLoggedAt = Number.NEGATIVE_INFINITY;
          this.note(key, state, 'recovered its full bound');
        }
      }
    } else if (outcome === 'slow' || outcome === 'congested') {
      const isRebuyLane = permit.lane === 'serialized_rebuy';
      const isHighPermit = permit.priority === 'high' && !isRebuyLane;
      if (isRebuyLane) {
        // Serialized rebuy/change-lane calls serialize on Postgres R(id) and are
        // already bounded to <= maxRebuyPerEvent / TournamentLaneCoordinator.
        // Neither slow 200s nor lock/gateway congestion on R(id) may halve the
        // tournament's general hand-path bound or cool `high` between-hands slots.
        // The lane keeps its own streak: `congestedStreak` is what the general
        // rule below halves on, and purchases queueing behind one another on
        // the database's own lane are not evidence about the hand path
        // (2026-12-30: one lane lock timeout armed the next hand-path answer
        // to halve the bound on its own).
        if (outcome === 'congested') {
          state.rebuyCongestedStreak++;
          const ceiling = Math.min(
            EVENT_DB_BACKOFF_BASE_MS * 2 ** Math.min(state.rebuyCongestedStreak - 1, 10),
            EVENT_DB_BACKOFF_MAX_MS
          );
          const pause = Math.round(ceiling * (0.5 + 0.5 * this.random()));
          state.nonHighCooling++;
          this.totalNonHighCooling++;
          state.cooling = state.highCooling + state.nonHighCooling;
          const timer = setTimeout(() => {
            state.coolingTimers.delete(timer);
            state.nonHighCooling = Math.max(0, state.nonHighCooling - 1);
            this.totalNonHighCooling = Math.max(0, this.totalNonHighCooling - 1);
            state.cooling = state.highCooling + state.nonHighCooling;
            this.pump();
            this.forgetIfIdle(key, state);
            this.syncRecoveryTimer();
          }, pause);
          (timer as { unref?: () => void }).unref?.();
          state.coolingTimers.add(timer);
        }
      } else {
        const at = this.now();
        state.lastCongestionOrSlowAt = at;
        if (isHighPermit) state.highTroubleStreak++;
        if (outcome === 'congested') state.congestedStreak++;
        else state.slowStreak++;
        const shouldHalve =
          outcome === 'slow'
            ? state.slowStreak >= 2 || state.congestedStreak >= 1
            : state.congestedStreak >= 2 || state.inFlight + state.cooling >= this.minPerEvent;
        if (shouldHalve && at - state.lastDecreaseAt >= EVENT_DB_DECREASE_INTERVAL_MS) {
          state.lastDecreaseAt = at;
          state.goodSinceIncrease = 0;
          const next = Math.max(this.floorFor(key), Math.floor(state.limit / 2));
          if (next < state.limit) {
            state.limit = next;
            this.note(key, state, `is congested (${outcome}); bound lowered`);
          }
        }
        if (outcome === 'congested') {
          const ceiling = Math.min(
            EVENT_DB_BACKOFF_BASE_MS * 2 ** Math.min(state.congestedStreak - 1, 10),
            EVENT_DB_BACKOFF_MAX_MS
          );
          // Jitter over the upper half, so a wave of refusals does not return as a wave.
          const pause = Math.round(ceiling * (0.5 + 0.5 * this.random()));
          if (isHighPermit) {
            state.highCooling++;
          } else {
            state.nonHighCooling++;
            this.totalNonHighCooling++;
          }
          state.cooling = state.highCooling + state.nonHighCooling;
          const timer = setTimeout(() => {
            state.coolingTimers.delete(timer);
            if (isHighPermit) {
              state.highCooling = Math.max(0, state.highCooling - 1);
            } else {
              state.nonHighCooling = Math.max(0, state.nonHighCooling - 1);
              this.totalNonHighCooling = Math.max(0, this.totalNonHighCooling - 1);
            }
            state.cooling = state.highCooling + state.nonHighCooling;
            this.pump();
            this.forgetIfIdle(key, state);
            this.syncRecoveryTimer();
          }, pause);
          (timer as { unref?: () => void }).unref?.();
          state.coolingTimers.add(timer);
        }
      }
    }
    if (permit.lane !== 'serialized_rebuy') {
      // The change lane serialises in the database and is slow by design: its
      // answers are evidence neither way about the hand path.
      if (outcome === 'slow' || outcome === 'congested') {
        state.lastRealTroubleAt = this.now();
        state.fastAnswersSinceTrouble = 0;
      } else if (
        (reported === 'ok' || reported === 'slow') &&
        outMs !== null &&
        outMs < EVENT_DB_SELF_HEAL_FAST_MS
      ) {
        state.fastAnswersSinceTrouble++;
      }
    }
    this.healIfFalselyThrottled(key, state, this.now());
    this.pump();
    this.observeStarved(state, this.now());
    this.forgetIfIdle(key, state);
    this.syncRecoveryTimer();
  }

  /** Keep the clock of a lane that stands below its full bound with calls parked. */
  private observeStarved(state: EventState, at: number): boolean {
    if (state.limit >= this.maxPerEvent || this.parkedCount(state) === 0) {
      state.starvedSince = Number.NaN;
      return false;
    }
    if (Number.isNaN(state.starvedSince)) state.starvedSince = at;
    return true;
  }

  /**
   * A RESTART IS NEVER THE ONLY CURE (see the head of this file). Give a lane
   * its full bound back when it is throttled with calls parked and the
   * database is shown, on this bulkhead's own clock, to be answering fast.
   * Every test must pass; a really slow or silent database fails at least one.
   */
  private healIfFalselyThrottled(key: string, state: EventState, at: number): boolean {
    if (this.open || !this.observeStarved(state, at)) return false;
    if (at - state.starvedSince < EVENT_DB_SELF_HEAL_AFTER_MS) return false;
    if (at - state.lastRealTroubleAt < EVENT_DB_SELF_HEAL_AFTER_MS) return false;
    if (state.cooling > 0) return false;
    if (state.fastAnswersSinceTrouble < EVENT_DB_SELF_HEAL_FAST_ANSWERS) return false;
    // A hand-path call still out past the slow mark: the database is silent on it.
    for (const waitedOn of state.out) {
      if (waitedOn.lane === 'serialized_rebuy') continue;
      if (at - (waitedOn.admittedAt ?? at) >= EVENT_DB_SLOW_CALL_MS) return false;
    }
    const from = state.limit;
    state.limit = this.maxPerEvent;
    state.goodSinceIncrease = 0;
    state.congestedStreak = 0;
    state.slowStreak = 0;
    state.highTroubleStreak = 0;
    state.lastCongestionOrSlowAt = Number.NEGATIVE_INFINITY;
    state.starvedSince = Number.NaN;
    state.fastAnswersSinceTrouble = 0;
    this.selfHealsTotal++;
    state.lastLoggedAt = Number.NEGATIVE_INFINITY;
    this.note(
      key,
      state,
      `healed itself: bound ${from} with calls parked while the database answered fast; full bound restored`
    );
    return true;
  }

  /** How many times a lane healed itself, and how many 'slow' labels were not believed. */
  selfHealTotals(): { selfHeals: number; disbelievedSlowLabels: number } {
    return {
      selfHeals: this.selfHealsTotal,
      disbelievedSlowLabels: this.disbelievedSlowLabelsTotal,
    };
  }

  /** The bound a troubled event of this size settles at (see "A LARGE EVENT'S FLOOR IS ITS SIZE"). */
  private floorFor(key: string): number {
    const tables = this.activeTablesByEvent.get(key) ?? 1;
    const ceiling = Math.max(
      this.minPerEvent,
      Math.floor(this.maxPerEvent * EVENT_DB_LARGE_EVENT_FLOOR_FRACTION)
    );
    return Math.min(ceiling, Math.max(this.minPerEvent, Math.ceil(Math.sqrt(tables))));
  }

  /**
   * The engine is stopping. Release every parked call and stop counting, so a
   * final write is never held here. In-flight permits release as usual.
   */
  openForShutdown(): void {
    if (this.open) return;
    this.open = true;
    if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.totalNonHighCooling = 0;
    for (const [, state] of this.events) {
      for (const timer of state.coolingTimers) clearTimeout(timer);
      state.coolingTimers.clear();
      state.cooling = 0;
      state.highCooling = 0;
      state.nonHighCooling = 0;
      for (const waiter of [
        ...state.highQueue.splice(0),
        ...state.midhandQueue.splice(0),
        ...state.normalQueue.splice(0),
        ...state.rebuyQueue.splice(0),
      ]) {
        if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
        waiter.permit.released = true;
        waiter.resolve(PASS_THROUGH);
      }
    }
    this.waiting.clear();
  }

  /** Calls of one event waiting for a slot now. 0 for an event with no lane. */
  parkedFor(key: string): number {
    const state = this.events.get(key);
    return state ? this.parkedCount(state) : 0;
  }

  snapshot(): EventDbBulkheadSnapshot {
    this.sweepRecoveredEvents(this.now());
    this.refreshTransit();
    let high = 0;
    let midhand = 0;
    let normal = 0;
    let rebuy = 0;
    for (const state of this.events.values()) {
      high += state.highQueue.length;
      midhand += state.midhandQueue.length;
      normal += state.normalQueue.length;
      rebuy += state.rebuyQueue.length;
    }
    return {
      open: this.open,
      totalInFlight: this.totalInFlight,
      nonHighInFlight: this.totalNonHighInFlight,
      parkedTotal: this.parkedTotal,
      parkTimeoutsTotal: this.parkTimeoutsTotal,
      refusedFullTotal: this.refusedFullTotal,
      parkedByPriority: { high, midhand, normal, rebuy },
      maxPerEvent: this.maxPerEvent,
      maxAllEvents: this.maxAllEvents,
      maxAllEventsNonHigh: this.maxAllEventsNonHigh,
      maxAllEventsOnTheWire: this.onTheWireCeiling(this.maxAllEvents),
      maxAllEventsNonHighOnTheWire: this.allEventsNonHighOnTheWireCeiling(),
      effectiveAllEventsOnTheWireCeiling:
        this.transitFloorNow === null
          ? this.maxAllEvents
          : this.onTheWireCeiling(this.maxAllEvents),
      effectivePerEventOnTheWireCeiling:
        this.transitFloorNow === null
          ? this.maxPerEvent
          : this.eventOnTheWireCeiling(this.maxPerEvent),
      transitFloorMs:
        this.transitFloorNow === null ? null : Math.round(this.transitFloorNow * 10) / 10,
      inTransit: this.totalInTransit,
      peakInFlight: this.peakInFlight,
      events: [...this.events].map(([key, state]) => ({
        key,
        inFlight: state.inFlight,
        cooling: state.cooling,
        limit: state.limit,
        parked: this.parkedCount(state),
      })),
    };
  }

  /**
   * Bounded Prometheus exposition lines for /metrics (always present, even at
   * zero on cold start, with zero per-event cardinality).
   */
  toPrometheusLines(): string[] {
    const nowMs = this.now();
    this.sweepRecoveredEvents(nowMs);
    this.refreshTransit();
    let parkedCurrent = 0;
    let parkedHigh = 0;
    let parkedMidhand = 0;
    let parkedNormal = 0;
    let oldestHighMs = 0;
    let oldestMidhandMs = 0;
    let oldestNormalMs = 0;
    let coolingCurrent = 0;
    let throttledEvents = 0;
    const starved = this.observeStarvedLanes(nowMs);
    for (const state of this.events.values()) {
      parkedCurrent += this.parkedCount(state);
      parkedHigh += state.highQueue.length;
      parkedMidhand += state.midhandQueue.length;
      parkedNormal += state.normalQueue.length + state.rebuyQueue.length;
      if (state.highQueue.length > 0) {
        const age = Math.max(0, nowMs - state.highQueue[0].enqueuedAt);
        if (age > oldestHighMs) oldestHighMs = age;
      }
      if (state.midhandQueue.length > 0) {
        const age = Math.max(0, nowMs - state.midhandQueue[0].enqueuedAt);
        if (age > oldestMidhandMs) oldestMidhandMs = age;
      }
      if (state.normalQueue.length > 0) {
        const age = Math.max(0, nowMs - state.normalQueue[0].enqueuedAt);
        if (age > oldestNormalMs) oldestNormalMs = age;
      }
      if (state.rebuyQueue.length > 0) {
        const age = Math.max(0, nowMs - state.rebuyQueue[0].enqueuedAt);
        if (age > oldestNormalMs) oldestNormalMs = age;
      }
      coolingCurrent += state.cooling;
      if (state.limit < this.maxPerEvent) throttledEvents++;
    }
    const lines = [
      '# HELP poker_event_db_bulkhead_open 1 when the event database bulkhead is open for shutdown (bypassing concurrency bounds), 0 during normal operation',
      '# TYPE poker_event_db_bulkhead_open gauge',
      `poker_event_db_bulkhead_open ${this.open ? 1 : 0}`,
      '# HELP poker_event_db_bulkhead_in_flight Current in-flight event-scoped database calls across all tournaments',
      '# TYPE poker_event_db_bulkhead_in_flight gauge',
      `poker_event_db_bulkhead_in_flight ${this.totalInFlight}`,
      '# HELP poker_event_db_bulkhead_in_transit In-flight event-scoped database calls still inside the measured transit floor (on the wire, holding no pool connection, not counted against the pool-fraction bounds)',
      '# TYPE poker_event_db_bulkhead_in_transit gauge',
      `poker_event_db_bulkhead_in_transit ${this.totalInTransit}`,
      '# HELP poker_event_db_bulkhead_in_flight_peak Most event-scoped database calls on the wire at one moment since this engine process started; the measurement the all-events ceiling on the wire is set from',
      '# TYPE poker_event_db_bulkhead_in_flight_peak gauge',
      `poker_event_db_bulkhead_in_flight_peak ${this.peakInFlight}`,
      '# HELP poker_event_db_bulkhead_on_the_wire_ceiling Hard engine-side ceiling on event-scoped database calls on the wire across all tournaments; no call is admitted past it whatever the transit floor says',
      '# TYPE poker_event_db_bulkhead_on_the_wire_ceiling gauge',
      `poker_event_db_bulkhead_on_the_wire_ceiling ${this.onTheWireCeiling(this.maxAllEvents)}`,
      '# HELP poker_event_db_bulkhead_transit_floor_ms Measured round-trip time to the database when it does no work; -1 when there is no measurement and every in-flight call counts against the bounds',
      '# TYPE poker_event_db_bulkhead_transit_floor_ms gauge',
      `poker_event_db_bulkhead_transit_floor_ms ${this.transitFloorNow === null ? -1 : Math.round(this.transitFloorNow)}`,
      '# HELP poker_event_db_bulkhead_parked_current Current event-scoped database calls parked waiting for a bulkhead slot',
      '# TYPE poker_event_db_bulkhead_parked_current gauge',
      `poker_event_db_bulkhead_parked_current ${parkedCurrent}`,
      '# HELP poker_event_db_bulkhead_parked_by_priority Current parked event-scoped database calls split by queue priority',
      '# TYPE poker_event_db_bulkhead_parked_by_priority gauge',
      `poker_event_db_bulkhead_parked_by_priority{priority="high"} ${parkedHigh}`,
      `poker_event_db_bulkhead_parked_by_priority{priority="midhand"} ${parkedMidhand}`,
      `poker_event_db_bulkhead_parked_by_priority{priority="normal"} ${parkedNormal}`,
      '# HELP poker_event_db_bulkhead_oldest_parked_ms Milliseconds the oldest currently parked bulkhead call has waited per priority; 0 when none',
      '# TYPE poker_event_db_bulkhead_oldest_parked_ms gauge',
      `poker_event_db_bulkhead_oldest_parked_ms{priority="high"} ${Math.round(oldestHighMs)}`,
      `poker_event_db_bulkhead_oldest_parked_ms{priority="midhand"} ${Math.round(oldestMidhandMs)}`,
      `poker_event_db_bulkhead_oldest_parked_ms{priority="normal"} ${Math.round(oldestNormalMs)}`,
      '# HELP poker_event_db_bulkhead_cooling_current Current bulkhead slots cooling after database congestion',
      '# TYPE poker_event_db_bulkhead_cooling_current gauge',
      `poker_event_db_bulkhead_cooling_current ${coolingCurrent}`,
      '# HELP poker_event_db_bulkhead_active_events Active tournament event lanes currently tracked by the database bulkhead',
      '# TYPE poker_event_db_bulkhead_active_events gauge',
      `poker_event_db_bulkhead_active_events ${this.events.size}`,
      '# HELP poker_event_db_bulkhead_throttled_events Active tournament event lanes currently throttled below their normal concurrency limit',
      '# TYPE poker_event_db_bulkhead_throttled_events gauge',
      `poker_event_db_bulkhead_throttled_events ${throttledEvents}`,
      '# HELP poker_event_db_bulkhead_lane_starved_oldest_seconds Longest time any tournament lane has been throttled below its full bound with calls parked behind it',
      '# TYPE poker_event_db_bulkhead_lane_starved_oldest_seconds gauge',
      `poker_event_db_bulkhead_lane_starved_oldest_seconds ${Math.round((starved[0]?.ms ?? 0) / 1000)}`,
      '# HELP poker_event_db_bulkhead_lane_starved_seconds Time one tournament lane has been throttled below its full bound with calls parked behind it; a series exists only past one minute',
      '# TYPE poker_event_db_bulkhead_lane_starved_seconds gauge',
      ...starved
        .filter((lane) => lane.ms >= EVENT_DB_STARVED_PUBLISH_MS)
        .slice(0, EVENT_DB_STARVED_SERIES_CAP)
        .map(
          (lane) =>
            `poker_event_db_bulkhead_lane_starved_seconds{tournament_id="${lane.key.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64)}"} ${Math.round(lane.ms / 1000)}`
        ),
      '# HELP poker_event_db_bulkhead_parked_total Cumulative event-scoped database calls parked by the bulkhead',
      '# TYPE poker_event_db_bulkhead_parked_total counter',
      `poker_event_db_bulkhead_parked_total ${this.parkedTotal}`,
      '# HELP poker_event_db_bulkhead_park_timeouts_total Cumulative parked event-scoped database calls whose caller deadline expired before acquiring a slot',
      '# TYPE poker_event_db_bulkhead_park_timeouts_total counter',
      `poker_event_db_bulkhead_park_timeouts_total ${this.parkTimeoutsTotal}`,
      '# HELP poker_event_db_bulkhead_refused_full_total Cumulative event-scoped database calls refused immediately because the bulkhead wait queue was full',
      '# TYPE poker_event_db_bulkhead_refused_full_total counter',
      `poker_event_db_bulkhead_refused_full_total ${this.refusedFullTotal}`,
      '# HELP poker_event_db_bulkhead_self_heals_total Cumulative times a tournament lane throttled with calls parked got its full bound back by itself because the database was answering fast on the bulkhead own clock',
      '# TYPE poker_event_db_bulkhead_self_heals_total counter',
      `poker_event_db_bulkhead_self_heals_total ${this.selfHealsTotal}`,
      '# HELP poker_event_db_bulkhead_disbelieved_slow_labels_total Cumulative slow labels not believed because the call was out for less than the slow mark on the bulkhead own clock',
      '# TYPE poker_event_db_bulkhead_disbelieved_slow_labels_total counter',
      `poker_event_db_bulkhead_disbelieved_slow_labels_total ${this.disbelievedSlowLabelsTotal}`,
      '# HELP poker_event_db_bulkhead_queue_wait_ms Milliseconds parked event-scoped database calls waited in the bulkhead queue before admission, split by priority',
      '# TYPE poker_event_db_bulkhead_queue_wait_ms histogram',
    ];
    for (const priority of ['high', 'midhand', 'normal'] as const) {
      const h = this.waitByPriority[priority];
      for (let i = 0; i < EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length; i++) {
        lines.push(
          `poker_event_db_bulkhead_queue_wait_ms_bucket{priority="${priority}",le="${EVENT_DB_QUEUE_WAIT_BUCKETS_MS[i]}"} ${h.buckets[i]}`
        );
      }
      lines.push(
        `poker_event_db_bulkhead_queue_wait_ms_bucket{priority="${priority}",le="+Inf"} ${h.count}`
      );
      lines.push(`poker_event_db_bulkhead_queue_wait_ms_sum{priority="${priority}"} ${h.sum}`);
      lines.push(`poker_event_db_bulkhead_queue_wait_ms_count{priority="${priority}"} ${h.count}`);
    }
    return lines;
  }

  /**
   * A LANE THROTTLED WITH CALLS PARKED BEHIND IT IS TIMED (2026-12-30).
   *
   * On 2026-12-30 the Nightly 35K's lane sat below its full bound with over 200
   * calls parked for 40 minutes while the database answered in about 100 ms.
   * /metrics said only that one event was throttled, with no name and no
   * duration, so no rule could tell a two-second dip from a starved event.
   * Read at scrape time: a lane is starved while its bound is below the full
   * per-event bound and at least one call is parked. One clear reading does
   * not end it; EVENT_DB_STARVED_CLEAR_MS of clear readings does. Longest first.
   */
  private observeStarvedLanes(nowMs: number): Array<{ key: string; ms: number }> {
    for (const [key, state] of this.events) {
      if (state.limit < this.maxPerEvent && this.parkedCount(state) > 0) {
        const lane = this.starvedLanes.get(key);
        if (lane) lane.lastStarvedAt = nowMs;
        else this.starvedLanes.set(key, { since: nowMs, lastStarvedAt: nowMs });
      }
    }
    const out: Array<{ key: string; ms: number }> = [];
    for (const [key, lane] of this.starvedLanes) {
      if (nowMs - lane.lastStarvedAt >= EVENT_DB_STARVED_CLEAR_MS) this.starvedLanes.delete(key);
      else out.push({ key, ms: Math.max(0, nowMs - lane.since) });
    }
    return out.sort((a, b) => b.ms - a.ms);
  }

  private perEventNonHighLimit(limit: number): number {
    if (limit < 6) return limit;
    return Math.max(1, Math.floor(limit * this.nonHighPerEventFraction));
  }

  private canAdmitNonHigh(state: EventState): boolean {
    const perEvent = this.perEventNonHighLimit(state.limit);
    const ownHeld = state.nonHighInFlight - state.nonHighInTransit;
    if (
      ownHeld + state.nonHighCooling >= perEvent ||
      state.nonHighInFlight + state.nonHighCooling >=
        this.eventNonHighOnTheWireCeiling(state.limit, perEvent) ||
      this.totalNonHighInFlight + this.totalNonHighCooling >=
        this.allEventsNonHighOnTheWireCeiling()
    ) {
      return false;
    }
    if (
      this.totalNonHighInFlight - this.totalNonHighInTransit + this.totalNonHighCooling <
      this.maxAllEventsNonHigh
    ) {
      return true;
    }
    // The non-high calls held are another event's (EVENT_DB_HELD_OVERFLOW).
    return (
      this.totalNonHighInFlight < this.heldOverflowCeiling(this.maxAllEventsNonHigh) &&
      ownHeld + state.nonHighCooling < this.perEventNonHighLimit(this.floorFor(state.key))
    );
  }

  /**
   * NO CALL OF AN EVENT WAITS FOR EVER BEHIND ITS OWN HANDS (Nightly 35K,
   * 2026-12-30).
   *
   * `high` calls may run past the event's bound: four reserved slots above a
   * throttled bound of six, the large-field borrow, the transit overflow.
   * A non-high call is admitted only below the bound itself. So while an
   * event's tables kept at least `limit` hand calls in flight, every freed
   * slot went to the next hand call and nothing else of the event was
   * admitted at all: 200 parked sweep, bust and table-load calls against
   * `nonHigh=0/16`, each leaving at its 15 s deadline. The existing turn
   * counters did not see it, because they count only while a non-high call is
   * admissible, and here none ever was.
   *
   * A `normal` call (a sweep or resume read, or a change-lane call no table
   * waits on) is OWED a slot when it is parked and its own shares have room
   * (its per-event and fleet non-high bounds, and for a change-lane call its
   * lane); it is KEPT OUT when the only thing then refusing it is this
   * event's occupancy. `high` admissions made while one is kept out are
   * counted, and after EVENT_DB_HIGH_PRIORITY_BURST_LIMIT of them no further
   * `high` call of the event is admitted until one such call has gone
   * (highMayBeAdmitted): the freed slots stay empty until the bound has room.
   * The hold ends by itself when that call is admitted or leaves the queue,
   * and it never engages for a call its own share keeps out. No bound is
   * raised. `midhand` snapshot writes keep their own turn rules and neither
   * engage nor end the hold.
   */
  private nonHighOwedASlot(state: EventState): boolean {
    const laneHead = state.rebuyQueue[0];
    const waiting =
      state.normalQueue.length > 0 ||
      (laneHead !== undefined &&
        laneHead.priority !== 'high' &&
        state.rebuyInFlight < this.rebuyLimitFor(state) &&
        this.totalRebuyInFlight < this.allEventsRebuyLimit());
    return waiting && this.canAdmitNonHigh(state);
  }

  private nonHighKeptOutByOccupancy(state: EventState): boolean {
    return (
      this.nonHighOwedASlot(state) &&
      !(this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false))
    );
  }

  /** Room for a `high` call, unless the event owes its next slot to a non-high one. */
  private highMayBeAdmitted(state: EventState): boolean {
    if (!this.eventHasRoom(state, true) || !this.allEventsHaveRoomFor(state, true)) return false;
    return !(
      state.highServedPastKeptOutNonHigh >= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT &&
      this.nonHighOwedASlot(state)
    );
  }

  private eventNonHighOnTheWireCeiling(limit: number, perEvent: number): number {
    const ceiling = this.onTheWireCeiling(perEvent);
    if (this.transitFloorNow === null) return ceiling;
    const reservedForHigh = Math.max(0, limit - perEvent);
    return Math.max(
      perEvent,
      Math.min(
        ceiling,
        this.heldOverflowCeiling(perEvent),
        this.eventOnTheWireCeiling(limit) - reservedForHigh
      )
    );
  }

  private allEventsNonHighOnTheWireCeiling(): number {
    const ceiling = this.onTheWireCeiling(this.maxAllEventsNonHigh);
    if (this.transitFloorNow === null) return ceiling;
    return Math.max(
      this.maxAllEventsNonHigh,
      Math.min(ceiling, this.heldOverflowCeiling(this.maxAllEvents))
    );
  }

  /** The hard engine-side ceiling that stands behind a pool-fraction bound. */
  private onTheWireCeiling(bound: number): number {
    return Math.floor(bound * this.transitHeadroom);
  }

  private effectiveEventLimit(state: EventState, isHigh: boolean): number {
    if (!isHigh) return state.limit;
    let limit = state.limit;
    // Isolate `high` between-hands calls from `normal` sweep slowness/congestion:
    // while `high` itself has zero trouble streak and zero `high` cooling, keep its
    // healthy reserved slots open above `minPerEvent`.
    if (
      state.highTroubleStreak === 0 &&
      state.highCooling === 0 &&
      this.maxPerEvent >= 6 &&
      this.maxPerEvent >= this.minPerEvent
    ) {
      const reservedHigh = Math.max(
        0,
        this.maxPerEvent - this.perEventNonHighLimit(this.maxPerEvent)
      );
      limit = Math.min(this.maxPerEvent, Math.max(limit, this.floorFor(state.key) + reservedHigh));
    }
    // Dynamic `high` headroom borrowing for large active tournaments (`activeTables > maxPerEvent`)
    // only while healthy (`state.limit >= maxPerEvent`, `highCooling === 0`) and global held calls
    // leave at least `minPerEvent` (6) free slots for sibling tournaments.
    const activeTables = this.activeTablesByEvent.get(state.key) ?? 1;
    if (
      activeTables > this.maxPerEvent &&
      state.limit >= this.maxPerEvent &&
      state.highTroubleStreak === 0 &&
      state.highCooling === 0 &&
      this.totalInFlight - this.totalInTransit < this.maxAllEvents - this.minPerEvent
    ) {
      const borrowBonus = Math.min(
        6,
        Math.ceil(Math.sqrt(activeTables) - Math.sqrt(this.maxPerEvent))
      );
      limit = state.limit + Math.max(0, borrowBonus);
    }
    return limit;
  }

  /**
   * Room under one event's bound. Calls past the transit floor (and cooling
   * slots) are counted against the bound itself; every call on the wire is
   * counted against the hard ceiling. Non-high transit overshoot above
   * `perEventNonHighLimit` never consumes `high`'s reserved per-event slots
   * while total held calls remain under the event's held-overflow ceiling.
   */
  private eventHasRoom(state: EventState, isHigh = false): boolean {
    const effectiveLimit = this.effectiveEventLimit(state, isHigh);
    const wireCooling = isHigh ? state.highCooling : state.cooling;
    if (state.inFlight + wireCooling >= this.eventOnTheWireCeiling(effectiveLimit)) return false;
    if (state.inFlight - state.inTransit + state.cooling < state.limit) return true;
    const ownTotalHeld = state.inFlight - state.inTransit;
    if (isHigh && ownTotalHeld + state.highCooling < this.heldOverflowCeiling(effectiveLimit)) {
      const ownNonHighHeld = Math.max(0, state.nonHighInFlight - state.nonHighInTransit);
      const ownHighHeld = Math.max(0, ownTotalHeld - ownNonHighHeld);
      return (
        ownHighHeld +
          Math.min(ownNonHighHeld, this.perEventNonHighLimit(state.limit)) +
          state.highCooling <
        effectiveLimit
      );
    }
    return false;
  }

  /**
   * One event's ceiling on the wire. Everything on the wire can end up held,
   * so it stays bounded by both `heldOverflowCeiling(limit)` (24 at limit=16,
   * preventing one busy MTT from landing 25-30 held calls past `maxAllEvents`
   * when transit collapses as in 2026-12-22 02:42Z Nightly 35K `18f7c294`) and
   * an event's floor below the fleet held-overflow ceiling (`leavesAFloor`).
   */
  private eventOnTheWireCeiling(limit: number): number {
    const ceiling = this.onTheWireCeiling(limit);
    if (this.transitFloorNow === null) return ceiling;
    const leavesAFloor = this.heldOverflowCeiling(this.maxAllEvents) - this.minPerEvent;
    return Math.max(limit, Math.min(ceiling, leavesAFloor, this.heldOverflowCeiling(limit)));
  }

  /** Calls held past the all-events bound that an event not being held may still add to. */
  private heldOverflowCeiling(bound: number): number {
    return this.transitFloorNow === null ? bound : Math.floor(bound * EVENT_DB_HELD_OVERFLOW);
  }

  /** Whether any event at all could be admitted: the pump's loop guard. */
  private anyEventMayOpen(): boolean {
    if (this.totalInFlight >= this.onTheWireCeiling(this.maxAllEvents)) return false;
    return (
      this.totalInFlight - this.totalInTransit < this.heldOverflowCeiling(this.maxAllEvents) ||
      this.totalInFlight < this.heldOverflowCeiling(this.maxAllEvents)
    );
  }

  /**
   * Room under the bound on every event together, counted the same way, asked
   * for one event. Once the calls held have reached the bound they are some
   * other event's unless this event holds its floor's worth of them itself
   * (EVENT_DB_HELD_OVERFLOW), and non-high transit overshoot past
   * `maxAllEventsNonHigh` never steals `high`'s reserved global between-hands
   * slots while total held calls remain below the held-overflow ceiling.
   */
  private allEventsHaveRoomFor(state: EventState, isHigh = false): boolean {
    if (this.totalInFlight >= this.onTheWireCeiling(this.maxAllEvents)) return false;
    if (this.totalInFlight - this.totalInTransit < this.maxAllEvents) return true;
    const totalHeld = this.totalInFlight - this.totalInTransit;
    if (isHigh && totalHeld < this.heldOverflowCeiling(this.maxAllEvents)) {
      const nonHighHeld = Math.max(0, this.totalNonHighInFlight - this.totalNonHighInTransit);
      const highHeld = Math.max(0, totalHeld - nonHighHeld);
      if (highHeld + Math.min(nonHighHeld, this.maxAllEventsNonHigh) < this.maxAllEvents) {
        return true;
      }
    }
    // Past the bound every call counts, on the wire or not, so the calls held never pass the ceiling.
    return (
      this.totalInFlight < this.heldOverflowCeiling(this.maxAllEvents) &&
      state.inFlight - state.inTransit < this.floorFor(state.key)
    );
  }

  /**
   * Credit active in-flight permits for a local event-loop stall (V8 GC or
   * synchronous CPU pause) so healthy in-transit database calls do not falsely
   * age past `transitFloorNow` into "held" and trigger a fleet-wide bulkhead
   * freeze across `inFlight=0` sibling tournaments.
   *
   * Bounded per stall (`EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS`) and per permit
   * (`EVENT_DB_MAX_STALL_CREDIT_PER_PERMIT_MS`), and never mutates `admittedAt`
   * so `TransitFloorEstimator` and slow-call accounting stay exact. A real DB
   * stall (healthy event loop, method not called) ages permits identically.
   */
  recordEventLoopStall(stallMs: number): void {
    if (this.open || this.transitHeadroom <= 1) return;
    if (!Number.isFinite(stallMs) || stallMs <= 0) return;
    const credit = Math.min(stallMs, EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS);
    const at = this.now();
    const activeRecent: EventDbPermit[] = [];
    for (const state of this.events.values()) {
      for (const permit of state.out) {
        if (permit.released || permit.admittedAt === undefined) continue;
        const alreadyCredited = permit.transitStallCreditMs ?? 0;
        const remainingAllowance = Math.max(
          0,
          EVENT_DB_MAX_STALL_CREDIT_PER_PERMIT_MS - alreadyCredited
        );
        const applied = Math.min(credit, remainingAllowance);
        const base = permit.transitAdmittedAt ?? permit.admittedAt;
        if (applied > 0) {
          permit.transitStallCreditMs = alreadyCredited + applied;
          permit.transitAdmittedAt = Math.min(at, base + applied);
        }
        const effectiveAt = permit.transitAdmittedAt ?? permit.admittedAt;
        if (at - effectiveAt < EVENT_DB_TRANSIT_FLOOR_MAX_MS) {
          activeRecent.push(permit);
        }
      }
    }
    if (activeRecent.length > 0) {
      activeRecent.sort(
        (a, b) =>
          (a.transitAdmittedAt ?? a.admittedAt ?? 0) - (b.transitAdmittedAt ?? b.admittedAt ?? 0)
      );
      this.recentAdmissions = activeRecent;
    }
    this.refreshTransit();
    if (this.waiting.size > 0 && !this.open) {
      this.pump();
    }
  }

  /** A call was let through: remember when, for the transit count and the floor. */
  private stampAdmission(permit: EventDbPermit): void {
    const at = this.now();
    permit.admittedAt = at;
    permit.transitAdmittedAt = at;
    permit.transitStallCreditMs = 0;
    // Both callers count the call in flight on their next line.
    if (this.totalInFlight + 1 > this.peakInFlight) this.peakInFlight = this.totalInFlight + 1;
    if (this.transitHeadroom > 1) this.recentAdmissions.push(permit);
    if (permit.key !== null) this.events.get(permit.key)?.out.add(permit);
  }

  /**
   * Recount the calls still inside the transit floor. They are the newest
   * admissions, so this walks only those: older entries leave from the front.
   * With no measurement nothing is in transit and every bound is the plain
   * in-flight count.
   */
  private refreshTransit(): void {
    for (const state of this.transitStates) {
      state.inTransit = 0;
      state.nonHighInTransit = 0;
    }
    this.transitStates = [];
    this.totalInTransit = 0;
    this.totalNonHighInTransit = 0;
    const at = this.now();
    const floor = this.transitHeadroom > 1 ? this.transit.floorMs(at) : null;
    this.transitFloorNow = floor;
    const recent = this.recentAdmissions;
    if (floor === null || floor <= 0) {
      // Keep the newest admissions bounded while there is nothing to measure against.
      if (recent.length > 0) {
        let keepFrom = 0;
        while (
          keepFrom < recent.length &&
          (recent[keepFrom].released ||
            at - (recent[keepFrom].transitAdmittedAt ?? recent[keepFrom].admittedAt ?? at) >=
              EVENT_DB_TRANSIT_FLOOR_MAX_MS)
        ) {
          keepFrom++;
        }
        if (keepFrom > 0) recent.splice(0, keepFrom);
      }
      return;
    }
    let keepFrom = 0;
    while (
      keepFrom < recent.length &&
      (recent[keepFrom].released ||
        at - (recent[keepFrom].transitAdmittedAt ?? recent[keepFrom].admittedAt ?? at) >= floor)
    ) {
      keepFrom++;
    }
    if (keepFrom > 0) recent.splice(0, keepFrom);
    for (const permit of recent) {
      if (permit.released || permit.key === null) continue;
      if (at - (permit.transitAdmittedAt ?? permit.admittedAt ?? at) >= floor) continue;
      const state = this.events.get(permit.key);
      if (!state) continue;
      if (state.inTransit === 0) this.transitStates.push(state);
      const nonHigh = permit.priority !== 'high';
      state.inTransit++;
      this.totalInTransit++;
      if (nonHigh) {
        state.nonHighInTransit++;
        this.totalNonHighInTransit++;
      }
    }
  }

  private canAdmitRebuy(state: EventState): boolean {
    if (state.rebuyQueue.length === 0) return false;
    if (state.rebuyInFlight >= this.rebuyLimitFor(state)) return false;
    // A call a table is waiting on (it leads the queue) answers only to its
    // own event's lane, like an admission straight from acquire.
    if (state.rebuyQueue[0].priority === 'high') return true;
    return this.canAdmitNonHigh(state) && this.totalRebuyInFlight < this.allEventsRebuyLimit();
  }

  /** Parked change-lane calls a table is waiting on (they lead the lane's queue). */
  private parkedTableWaitedLaneCalls(state: EventState): number {
    let n = 0;
    while (n < state.rebuyQueue.length && state.rebuyQueue[n].priority === 'high') n++;
    return n;
  }

  /** One event's rebuy lane: wider only while its add-on break holds its field. */
  private rebuyLimitFor(state: EventState): number {
    return state.fieldHeld
      ? Math.max(this.maxRebuyPerEvent, this.heldFieldRebuyPerEvent)
      : this.maxRebuyPerEvent;
  }

  /** The fleet-wide rebuy ceiling, raised by what each open hold added to its own event. */
  private allEventsRebuyLimit(): number {
    const extra = Math.max(0, this.heldFieldRebuyPerEvent - this.maxRebuyPerEvent);
    return Math.min(this.maxAllEvents, this.maxAllEventsRebuy + extra * this.heldFields.size);
  }

  private hasAdmissibleWaiter(state: EventState): boolean {
    const allowHigh = this.highMayBeAdmitted(state);
    const allowNonHigh = this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false);
    if (!allowHigh && !allowNonHigh) return false;
    if (allowHigh && state.highQueue.length > 0) return true;
    if (allowHigh && state.rebuyQueue[0]?.priority === 'high' && this.canAdmitRebuy(state)) {
      return true;
    }
    if (!allowNonHigh || !this.canAdmitNonHigh(state)) return false;
    return (
      state.midhandQueue.length > 0 ||
      state.normalQueue.length > 0 ||
      (state.rebuyQueue[0]?.priority !== 'high' && this.canAdmitRebuy(state))
    );
  }

  /**
   * Local queue selection after burst and capacity limits. A table-waited
   * change still uses the serialized queue, but competes as high across events
   * when it is next to be served.
   *   0 = general high, 1 = midhand, 2 = normal / admissible serialized_rebuy.
   */
  private nextPriorityRank(state: EventState): 0 | 1 | 2 {
    const allowHigh = this.highMayBeAdmitted(state);
    const allowNonHigh = this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false);
    const hasHigh = allowHigh && state.highQueue.length > 0;
    const nonHighAllowed = allowNonHigh && this.canAdmitNonHigh(state);
    const hasMidhand = nonHighAllowed && state.midhandQueue.length > 0;
    const hasAnyNormal =
      (nonHighAllowed && state.normalQueue.length > 0) ||
      (state.rebuyQueue[0]?.priority === 'high'
        ? allowHigh && this.canAdmitRebuy(state)
        : nonHighAllowed && this.canAdmitRebuy(state));
    // Normal/rebuy anti-starvation: after EVENT_DB_HIGH_PRIORITY_BURST_LIMIT consecutive
    // high admissions while normal/rebuy waiters stand ready, yield directly to normal
    // (rank 2) rather than letting midhand steal normal's anti-starvation turn.
    if (hasAnyNormal && state.consecutiveHighServed >= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT) {
      return 2;
    }
    const yieldHighToStarvedMidhand =
      hasMidhand &&
      state.nonHighInFlight === 0 &&
      state.consecutiveHighOverMidhand >= EVENT_DB_HIGH_OVER_MIDHAND_BURST_LIMIT;
    if (hasHigh && !yieldHighToStarvedMidhand) {
      return 0;
    }
    if (
      hasMidhand &&
      (!hasAnyNormal || state.consecutiveMidhandServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
    ) {
      return 1;
    }
    return 2;
  }

  /** Keep local FIFO identical when ranking an event and taking its next call. */
  private nextNormalOrLaneQueue(
    state: EventState,
    hasNormal: boolean,
    hasRebuy: boolean
  ): Waiter[] {
    return hasRebuy &&
      (!hasNormal || state.rebuyQueue[0].enqueuedAt < state.normalQueue[0].enqueuedAt)
      ? state.rebuyQueue
      : state.normalQueue;
  }

  /**
   * Hand free slots to parked calls. Within an event, by priority tier
   * (with bounded anti-starvation) and arrival order. Across events:
   *  1. Any idle waiting event (`inFlight === 0`) with an admissible waiter
   *     always goes first so a smaller tournament never starves behind
   *     saturated large events (incident 1e532243).
   *  2. Among eligible waiting events that already hold slots (`inFlight > 0`),
   *     prefer the event whose next admissible waiter is higher priority (high
   *     before midhand before normal/rebuy), so one tournament's normal
   *     rebuy/sweep backlog cannot head-of-line block another tournament's
   *     high-priority between-hands calls (2026-12-14).
   *  3. Break ties by fewest in-flight slots, then round-robin waiting order.
   */
  private pump(): void {
    while (this.waiting.size > 0) {
      this.refreshTransit();
      if (!this.anyEventMayOpen()) return;
      let anyNormalReady = false;
      for (const key of this.waiting) {
        const state = this.events.get(key);
        if (!state) continue;
        const allowHigh = this.highMayBeAdmitted(state);
        const allowNonHigh =
          this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false);
        if (
          allowNonHigh &&
          this.canAdmitNonHigh(state) &&
          (state.normalQueue.length > 0 ||
            (state.rebuyQueue[0]?.priority !== 'high' && this.canAdmitRebuy(state)))
        ) {
          anyNormalReady = true;
          break;
        }
        if (allowHigh && state.rebuyQueue[0]?.priority === 'high' && this.canAdmitRebuy(state)) {
          anyNormalReady = true;
          break;
        }
      }
      if (!anyNormalReady) {
        this.globalConsecutiveMidhandServed = 0;
      }
      const forceNormalTurn =
        anyNormalReady && this.globalConsecutiveMidhandServed >= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT;

      let bestKey: string | null = null;
      let bestState: EventState | null = null;
      let bestIdle = false;
      let bestRank: 0 | 1 | 2 | 3 = 3;
      let bestInFlight = Infinity;
      let bestEnqueuedAt = Infinity;
      for (const key of [...this.waiting]) {
        const state = this.events.get(key);
        if (!state || this.parkedCount(state) === 0) {
          this.waiting.delete(key);
          continue;
        }
        const allowHigh = this.highMayBeAdmitted(state);
        const allowNonHigh =
          this.eventHasRoom(state, false) && this.allEventsHaveRoomFor(state, false);
        if (!allowHigh && !allowNonHigh) continue;
        if (!this.hasAdmissibleWaiter(state)) continue;
        let rank: 0 | 1 | 2 | 3 = this.nextPriorityRank(state);
        if (forceNormalTurn && rank === 1) {
          // On a fleet-wide midhand anti-starvation turn, demote midhand (1) behind
          // normal/rebuy (2) while leaving high (0) strictly untouched.
          const eventHasNormal =
            (allowNonHigh &&
              this.canAdmitNonHigh(state) &&
              (state.normalQueue.length > 0 ||
                (state.rebuyQueue[0]?.priority !== 'high' && this.canAdmitRebuy(state)))) ||
            (allowHigh && state.rebuyQueue[0]?.priority === 'high' && this.canAdmitRebuy(state));
          rank = eventHasNormal ? 2 : 3;
        }
        // Tie-break equal-rank events and detect idle general-lane starvation using
        // general (non-rebuy) in-flight slots for general waiters, so slow
        // serialized_rebuy convoys on one event never starve its own live hand or
        // sweep reads behind zero-rebuy events (Wave 5B).
        const canRebuyHere =
          state.rebuyQueue[0]?.priority === 'high'
            ? allowHigh && this.canAdmitRebuy(state)
            : allowNonHigh && this.canAdmitNonHigh(state) && this.canAdmitRebuy(state);
        const hasNormal =
          allowNonHigh && this.canAdmitNonHigh(state) && state.normalQueue.length > 0;
        const nextIsRebuyOnly = rank === 2 && !hasNormal && canRebuyHere;
        const rawFairInFlight = nextIsRebuyOnly
          ? state.inFlight
          : state.inFlight - state.rebuyInFlight;
        const idle = rawFairInFlight === 0;
        const activeTables = Math.max(1, this.activeTablesByEvent.get(key) ?? 1);
        const fairInFlight = rawFairInFlight / Math.sqrt(activeTables);
        const head =
          rank === 0
            ? state.highQueue[0]
            : rank === 1 || rank === 3
              ? state.midhandQueue[0]
              : this.nextNormalOrLaneQueue(state, hasNormal, canRebuyHere)[0];
        // A parked seat move or bust must not lose its high priority to
        // another event's stream of hand calls just because it shares a queue
        // with purchases. Never lend that priority to an earlier normal read.
        const fleetRank = head.priority === 'high' ? 0 : rank;
        const headEnqueuedAt = head.enqueuedAt;
        const better =
          bestState === null ||
          (idle && !bestIdle) ||
          (idle === bestIdle &&
            (fleetRank < bestRank ||
              (fleetRank === bestRank &&
                (fairInFlight < bestInFlight ||
                  (fairInFlight === bestInFlight && headEnqueuedAt < bestEnqueuedAt)))));
        if (better) {
          bestIdle = idle;
          bestRank = fleetRank;
          bestInFlight = fairInFlight;
          bestEnqueuedAt = headEnqueuedAt;
          bestKey = key;
          bestState = state;
        }
      }
      if (!bestKey || !bestState) return;
      const bestAllowHigh = this.highMayBeAdmitted(bestState);
      const bestAllowNonHigh =
        this.eventHasRoom(bestState, false) && this.allEventsHaveRoomFor(bestState, false);
      const hasHigh = bestAllowHigh && bestState.highQueue.length > 0;
      const nonHighAllowed = bestAllowNonHigh && this.canAdmitNonHigh(bestState);
      const hasMidhand = nonHighAllowed && bestState.midhandQueue.length > 0;
      const hasNormal = nonHighAllowed && bestState.normalQueue.length > 0;
      const hasRebuy =
        bestState.rebuyQueue[0]?.priority === 'high'
          ? bestAllowHigh && this.canAdmitRebuy(bestState)
          : nonHighAllowed && this.canAdmitRebuy(bestState);
      const hasAnyNormal = hasNormal || hasRebuy;
      const forceLocalNormalFromHigh =
        hasAnyNormal && bestState.consecutiveHighServed >= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT;
      const yieldHighToStarvedMidhand =
        hasMidhand &&
        bestState.nonHighInFlight === 0 &&
        bestState.consecutiveHighOverMidhand >= EVENT_DB_HIGH_OVER_MIDHAND_BURST_LIMIT;
      const midhandAllowedByAntiStarvation =
        !forceNormalTurn && !forceLocalNormalFromHigh ? true : !hasAnyNormal;
      let waiter: Waiter;
      if (hasHigh && !forceLocalNormalFromHigh && !yieldHighToStarvedMidhand) {
        waiter = bestState.highQueue.shift()!;
        bestState.consecutiveHighServed = hasAnyNormal ? bestState.consecutiveHighServed + 1 : 0;
        bestState.consecutiveHighOverMidhand =
          hasMidhand && bestState.nonHighInFlight === 0
            ? bestState.consecutiveHighOverMidhand + 1
            : 0;
      } else if (
        hasMidhand &&
        midhandAllowedByAntiStarvation &&
        (!hasAnyNormal || bestState.consecutiveMidhandServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
      ) {
        waiter = bestState.midhandQueue.shift()!;
        bestState.consecutiveHighOverMidhand = 0;
        bestState.consecutiveMidhandServed = hasAnyNormal
          ? bestState.consecutiveMidhandServed + 1
          : 0;
        if (anyNormalReady) this.globalConsecutiveMidhandServed++;
      } else {
        waiter = this.nextNormalOrLaneQueue(bestState, hasNormal, hasRebuy).shift()!;
        bestState.consecutiveHighServed = 0;
        bestState.consecutiveHighOverMidhand = 0;
        bestState.consecutiveMidhandServed = 0;
        this.globalConsecutiveMidhandServed = 0;
      }
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      const waitedMs = Math.max(0, this.now() - waiter.enqueuedAt);
      // A lane wait is the database's own serialization moved here, not a
      // between-hands call kept from a free slot: it never reads as `high`.
      const hist =
        this.waitByPriority[waiter.lane === 'serialized_rebuy' ? 'normal' : waiter.priority];
      hist.count++;
      hist.sum += waitedMs;
      for (let i = 0; i < EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length; i++) {
        if (waitedMs <= EVENT_DB_QUEUE_WAIT_BUCKETS_MS[i]) hist.buckets[i]++;
      }
      this.stampAdmission(waiter.permit);
      if (waiter.priority === 'high') {
        if (this.nonHighKeptOutByOccupancy(bestState)) bestState.highServedPastKeptOutNonHigh++;
      } else if (waiter.priority === 'normal') {
        bestState.highServedPastKeptOutNonHigh = 0;
      }
      bestState.inFlight++;
      this.totalInFlight++;
      if (waiter.priority !== 'high') {
        bestState.nonHighInFlight++;
        this.totalNonHighInFlight++;
      }
      if (waiter.lane === 'serialized_rebuy') {
        bestState.rebuyInFlight++;
        if (waiter.priority !== 'high') this.totalRebuyInFlight++;
      }
      this.waiting.delete(bestKey);
      if (this.parkedCount(bestState) > 0) this.waiting.add(bestKey);
      waiter.resolve(waiter.permit);
    }
  }

  /**
   * Time-based recovery for throttled events. Pure call-count AIMD requires
   * ~210 consecutive ok calls to climb from 12 to 24, leaving quiet/late-stage
   * tournaments or finished/on-break events pinned below maxPerEvent for hours.
   * Stepping +2 per EVENT_DB_HEALTHY_RECOVERY_MS without slow/congested replies
   * (and resetting idle events after EVENT_DB_IDLE_RESET_MS) restores healthy
   * capacity cleanly while still backing off immediately if congestion returns.
   */
  private recoverLimitOnTime(key: string, state: EventState, at: number): boolean {
    if (
      state.limit >= this.maxPerEvent ||
      state.cooling > 0 ||
      !Number.isFinite(state.lastCongestionOrSlowAt)
    ) {
      return false;
    }
    const elapsed = at - state.lastCongestionOrSlowAt;
    if (elapsed < EVENT_DB_HEALTHY_RECOVERY_MS) return false;
    if (
      state.inFlight === 0 &&
      this.parkedCount(state) === 0 &&
      elapsed >= EVENT_DB_IDLE_RESET_MS
    ) {
      state.limit = this.maxPerEvent;
      state.goodSinceIncrease = 0;
      state.congestedStreak = 0;
      state.rebuyCongestedStreak = 0;
      state.slowStreak = 0;
      state.highTroubleStreak = 0;
      state.lastLoggedAt = Number.NEGATIVE_INFINITY;
      this.note(key, state, 'recovered its full bound after idle window');
      return true;
    }
    const steps = Math.floor(elapsed / EVENT_DB_HEALTHY_RECOVERY_MS);
    const nextLimit = Math.min(this.maxPerEvent, state.limit + steps * 2);
    state.lastCongestionOrSlowAt += steps * EVENT_DB_HEALTHY_RECOVERY_MS;
    if (nextLimit <= state.limit) return false;
    state.limit = nextLimit;
    state.goodSinceIncrease = 0;
    state.highTroubleStreak = 0;
    if (state.limit === this.maxPerEvent) {
      state.congestedStreak = 0;
      state.rebuyCongestedStreak = 0;
      state.slowStreak = 0;
      state.lastLoggedAt = Number.NEGATIVE_INFINITY;
      this.note(key, state, 'recovered its full bound');
    }
    return true;
  }

  private syncRecoveryTimer(): void {
    if (this.open || this.waiting.size === 0) {
      if (this.recoveryTimer !== null) {
        clearTimeout(this.recoveryTimer);
        this.recoveryTimer = null;
      }
      return;
    }
    const nowMs = this.now();
    let earliestDueMs = Number.POSITIVE_INFINITY;
    for (const [, state] of this.events) {
      if (
        state.limit < this.maxPerEvent &&
        state.cooling === 0 &&
        Number.isFinite(state.lastCongestionOrSlowAt)
      ) {
        const due = Math.max(
          1,
          EVENT_DB_HEALTHY_RECOVERY_MS - (nowMs - state.lastCongestionOrSlowAt)
        );
        if (due < earliestDueMs) earliestDueMs = due;
      }
    }
    if (!Number.isFinite(earliestDueMs)) {
      if (this.recoveryTimer !== null) {
        clearTimeout(this.recoveryTimer);
        this.recoveryTimer = null;
      }
      return;
    }
    if (this.recoveryTimer === null) {
      this.recoveryTimer = setTimeout(() => {
        this.recoveryTimer = null;
        this.sweepRecoveredEvents(this.now());
        this.syncRecoveryTimer();
      }, earliestDueMs);
      (this.recoveryTimer as { unref?: () => void }).unref?.();
    }
  }

  private sweepRecoveredEvents(nowMs: number): void {
    if (this.open) return;
    let recoveredAny = false;
    for (const [key, state] of [...this.events]) {
      if (state.limit < this.maxPerEvent && this.recoverLimitOnTime(key, state, nowMs)) {
        recoveredAny = true;
      }
      this.forgetIfIdle(key, state);
    }
    if (recoveredAny && this.waiting.size > 0) this.pump();
  }

  private generalParkedCount(state: EventState): number {
    return state.highQueue.length + state.midhandQueue.length + state.normalQueue.length;
  }

  private parkedCount(state: EventState): number {
    return this.generalParkedCount(state) + state.rebuyQueue.length;
  }

  private forgetIfIdle(key: string, state: EventState): void {
    if (
      state.inFlight === 0 &&
      state.cooling === 0 &&
      this.parkedCount(state) === 0 &&
      state.limit === this.maxPerEvent &&
      state.slowStreak === 0
    )
      this.events.delete(key);
  }

  /** A finished event that ended while throttled would otherwise stay forever. */
  private sweepIdle(): void {
    for (const [key, state] of this.events)
      if (state.inFlight === 0 && state.cooling === 0 && this.parkedCount(state) === 0)
        this.events.delete(key);
  }

  /** One line per event per ten seconds: the condition, never per-call noise. */
  private note(key: string, state: EventState, what: string): void {
    try {
      const at = this.now();
      if (at - state.lastLoggedAt < LOG_INTERVAL_MS) return;
      state.lastLoggedAt = at;
      this.log(
        `[EventDbBulkhead] tournament ${key} ${what}: bound=${state.limit} inFlight=${state.inFlight} cooling=${state.cooling} parked=${this.parkedCount(state)} allEvents=${this.totalInFlight}/${this.maxAllEvents} nonHigh=${this.totalNonHighInFlight}/${this.maxAllEventsNonHigh} inTransit=${this.totalInTransit} transitFloorMs=${this.transitFloorNow === null ? 'none' : Math.round(this.transitFloorNow)}`
      );
    } catch {
      /* reporting must never disturb a request */
    }
  }
}

/** The process's one bulkhead, shared by every bounded client in client.ts. */
export const eventDatabaseBulkhead = new EventDatabaseBulkhead();

/** Prometheus exposition lines for the process-wide event database bulkhead. */
export function eventDbBulkheadPrometheusLines(): string[] {
  return eventDatabaseBulkhead.toPrometheusLines();
}

/** How one finished attempt reads as evidence about its event's lane. */
export function classifyEventDbOutcome(
  status: number,
  errorCode: unknown,
  elapsedMs: number,
  options?: {
    errorMessage?: unknown;
    lane?: EventDbConcurrencyLane;
    /** Time in `elapsedMs` the engine's own event loop was stalled (eventLoopStall.ts). */
    loopStalledMs?: number;
  }
): EventDbOutcome {
  if (status === 502 || status === 503 || status === 504) return 'congested';
  if (status >= 400 && isExpectedRebuyPlayerBusy(errorCode, options?.errorMessage, options?.lane)) {
    return 'neutral';
  }
  // Whatever status PostgREST gives the SQLSTATE, the SQLSTATE is the evidence.
  if (status >= 400 && isCongestionSqlstate(errorCode)) return 'congested';
  if (elapsedMs >= EVENT_DB_SLOW_CALL_MS) {
    // The reply may have sat unread for as long as the loop was stalled: what
    // is left is all the database can be shown to have taken. Short of the
    // slow mark it is evidence neither way, not a prompt answer.
    return databaseHeldPastTheSlowMark(elapsedMs, options?.loopStalledMs) ? 'slow' : 'neutral';
  }
  // Any other 5xx is a fault in the work, not in the lane.
  if (status >= 500) return 'neutral';
  // A prompt 4xx is the database deciding: the lane itself answered.
  return 'ok';
}

/** A thrown attempt: a call the database held for at least EVENT_DB_SLOW_CALL_MS
 * is congestion. A caller's shorter abort (such as an observe-only 1.5 s
 * AbortSignal.timeout) is not evidence that the event's lane is congested, and
 * neither is our own 15 s deadline when almost all of it was spent parked in
 * this queue: `elapsedMs` counts from the moment the call left for the gateway
 * (Nightly 35K, 2026-12-30). Nor is time the engine's own event loop was
 * stalled (`loopStalledMs`, eventLoopStall.ts): a deadline that came due
 * while the loop could not read the reply does not show the database held it. */
export function classifyEventDbFailure(
  _error: unknown,
  elapsedMs: number,
  loopStalledMs?: number
): EventDbOutcome {
  return databaseHeldPastTheSlowMark(elapsedMs, loopStalledMs) ? 'congested' : 'neutral';
}

/** Whether the database is shown to have held a call for the slow mark once
 * the time its reply could have sat unread behind a stalled event loop is
 * taken off. A stall that is not a positive finite number takes nothing off. */
function databaseHeldPastTheSlowMark(
  elapsedMs: number,
  loopStalledMs: number | undefined
): boolean {
  const stalled =
    typeof loopStalledMs === 'number' && Number.isFinite(loopStalledMs) && loopStalledMs > 0
      ? loopStalledMs
      : 0;
  return elapsedMs - stalled >= EVENT_DB_SLOW_CALL_MS;
}
