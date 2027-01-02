# holdemThinViewBandReadsThePlatformRecord: Authority For The Live Switch

**State: LIVE ON since audit #308, 2027-01-02T14:16:21Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261224151135_horse_option_register_holdem_thin_view_band_reads_the_platfo.sql` (#14291). **Evidence MET** (graded once on unseen hands dealt 2026-12-25 00:00 to 2026-12-30 00:00 America/Chicago, `GRADE-GUARD 2026-12-30 02:55:52 CST name=memread28.job STATUS=CLEAN job_exit=0 exit=0`, `VERDICT: MET`, bars `P0` through `P8` all `PASS` on graded build `3fca7a9f6e448059d92d8c0e634a0f586ee6487e`; completed 60+ hours `>= 48h` watch-only `shadow` stage since audit #306 with `VERDICT=CLEAN`: `27,931` post-hardening re-decisions, `75,402` total at the 60h read, `19,477` person hands, `0` option breakers, `0` acted leaks). Bars written and hashed before any option code and before the grade window opened (`/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/BARS-PLATFORM-BAND.md`, sha256 `213cc5c34c75b72c6fcfc594577d6c0c5759f3438382ad3ff8f3880aaa130048`, and `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/BARS-PLATFORM-BAND-AMEND-1.md`, sha256 `3629cffd933cd45104b84ce5c6697b7dad3ad684a614bc0b44a6818113f3a41f`, accepted in `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/LEAD16-STATE.md` at line 757 on 2026-12-24 10:55 CST before the Dec 25 00:00 CST window opened; watch bars `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/WATCH-BARS-MEMREAD28.md`, sha256 `2c7c2ec17888bc23fc6a813b697145994174d8a1c1f8908c27e85dbea39da531`). This file does not switch anything on.

Built 2026-12-24 by PLO/NLH lead-25 worker memread28 (branch `agent/plo-lead25/memread28-platform-read`, merged as `5a72c0dc48e3` in #14291). The first consumer of the shared opponent read (`docs/HORSE-SHARED-OPPONENT-READ.md`, `server/src/engine/opponentKnowledge/consumers.d/holdemThinViewBandReadsThePlatformRecord.json`).

## Why

Owner, 2026-12-23: Horses must remember the players they meet. Measured that day: the deciding Horse's own view held 9.4% of the hands a new player had played in that game; in Hold'em tournaments a median 3 hands against 503 on the platform. The band read (`HorseMind.bandFor`: a nit raised, a maniac raised, loose caller, tight caller) takes an opponent's raise rate and VPIP from the deciding Horse's own row and only when that row holds 8 hands. From Dec 20 8 PM to Dec 24 9 AM Central the own row held under 8 hands on 60% to 65% of Hold'em tournament reads and 24% to 25% of Hold'em cash reads of a player with 50+ hands on the platform in that game and format; with one memory per Horse and opponent (`horseHoldsOneMemoryOfAnOpponent`) it is still 36% to 41% and 11% to 12%, because a Horse at a new table or event has not been dealt in with him. The floor-window options do not reach this case: they replace the rate only after the own row has passed its 8-hand gate. Root cause: `docs/horse-root-causes.d/a-decision-read-a-thinner-record-than-the-platform-held.md`.

Measured before the build (Hold'em, 108 players, 8,072 player-hands where a deciding Horse held under 8 hands and the platform row held 8+, one step ahead, each player one cluster): squared error against the population rate lower by 0.0314 +/- 0.0071 for VPIP (cash 0.0475 +/- 0.0130, tournaments 0.0200 +/- 0.0082) and by 0.0053 +/- 0.0014 for the raise rate (cash 0.0062 +/- 0.0018, tournaments 0.0048 +/- 0.0022); above zero on every Central day. The source and the scope were chosen on these hands: they are not evidence.

## What It Does

ONLY WHILE SWITCHED ON, in No Limit Hold'em cash and tournaments. Where the own row `bandFor` reads holds under 8 hands and the platform's shared row of THIS game and THIS format holds 8 or more (the exact table-size row with its sibling size, exactly as every exploit read takes it; the wider of its 120-hand and 30-hand windows; public counts of hands, VPIP hands and raise hands), the raise rate and the VPIP of the band read are that row's through the shared opponent read (`decisionOpponentKnowledge`, statistics `holdem.<format>.vpip` and `holdem.<format>.preflopRaise`): the counts shrunk to the population rate (cash VPIP 0.481, raise 0.122; tournaments 0.269, 0.119; measured Nov 22 to Dec 21) at the declared strength. The live rule's confidence `min(1, hands / 25)` and its thresholds (raise rate under 0.10 or over 0.30 on a raising line; VPIP over 0.50 or under 0.18 on a calling line) are applied unchanged.

Unchanged: an own row of 8+ hands (it answers alone, with its floor-window rate where that option is on); the exploit read's own widths (a credible outlier's opening or calling width still replaces the band after this read, on and off); every other read, gate, threshold and estimator; Omaha, short deck and every other game. Never another game, never the other format, never the Horse's individual row (it mixes formats), never the one-record blend. No card is read, shown or not. Nothing says who an opponent is: the same rows give the same read for any user id. No database read, no new store, no boot work.

## Prior anchor

- Baseline: With under 8 hands on both the deciding Horse's own row and the platform's shared row of this game and format, `thinViewBandRead` returns `null` and `HorseMind.bandFor` keeps the unchanged neutral default preflop band; where the own row holds under 8 hands and the platform row of this game and format holds 8 or more, `decisionOpponentKnowledge` shrinks the platform row's public counts toward the people-measured Hold'em population baseline rates (`THIN_VIEW_BAND_PRIORS`: cash VPIP `0.481`, preflopRaise `0.122` on `n = 8,666` hands; tournament VPIP `0.269`, preflopRaise `0.119` on `n = 30,356` hands, measured Nov 22 to Dec 21, 2026) at the declared shrinkage strengths (`holdem.<format>.vpip` `k = 8`, `holdem.<format>.preflopRaise` `k = 16`).
- Population weight: Never fitted to a mis-playing Horse field; the population priors come from public actions in people-present hands and carry fixed shrinkage pseudo-count weights (`k = 8` for VPIP, `k = 16` for preflopRaise in `server/src/engine/opponentKnowledge/OpponentKnowledge.ts`), bounded further by the live band rule's unchanged confidence factor `min(1, hands / 25)` and unchanged thresholds (raise rate `< 0.10` or `> 0.30` on a raising line; VPIP `> 0.50` or `< 0.18` on a calling line).
- Own record: Strict one-owner-per-read dominance — as soon as the deciding Horse's own row holds `>= 8` hands, `thinViewBandRead` returns `null` and the own row answers alone; below `8` own hands, the opponent's own public platform row of THIS game and THIS format dominates the population prior as his platform hand count grows past `k = 8` / `16`.
- No unshown cards: Reads public preflop participation and raise counts (`hands`, `vpip`, `pfr`) only; no hole card (shown or unshown) and no player-identity flag is ever read.

## How It Combines With The Memory Options

One owner per read, by the order of one `if` chain in `bandFor`. `horseHoldsOneMemoryOfAnOpponent` and `opponentMemoryCountsEveryHand` change what the own row holds; `observerEntryReadsTheFloorRecordWindowed` and `preflopRaiseReadsTheFloorRecordWindowed` change the rate an own row of 8+ hands returns; `opponentPreflopReadsStartFromHisSharedRecord` (added later in #15039 as a downstream `else if` branch) stands down whenever `holdemThinViewBandReadsThePlatformRecord` is active. This option answers only when the own row, whatever it is, holds under 8 hands. Any of them on or off: a band read has exactly one source, and the receipt below marks the decisions this option answered.

## Receipts

Per hand (decision record rule receipts): `thin_view_band_read` (a band read of the decision took an opponent's two rates from the platform row), `thin_view_band_read_moved` (a rate crossed a threshold, so the band differs from the default). Route trail: `src:kn:holdem.<format>.<stat>:<tier>.row`.

## Evidence

### Grade 2026-12-30

One grade on the completed unseen window 2026-12-25 00:00 to 2026-12-30 00:00 America/Chicago (`/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/grade-2026-12-30.out`, sha256 `8193955dd8a34dfb4be0356e0258102e287a99b849814f309b92cd50fdae4afc`), graded once on build `3fca7a9f6e448059d92d8c0e634a0f586ee6487e` (`/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/job/BUILD`) against pre-registered bars `BARS-PLATFORM-BAND.md` (sha256 `213cc5c34c75b72c6fcfc594577d6c0c5759f3438382ad3ff8f3880aaa130048`) and `BARS-PLATFORM-BAND-AMEND-1.md` (sha256 `3629cffd933cd45104b84ce5c6697b7dad3ad684a614bc0b44a6818113f3a41f`, accepted before the window opened). Guard line: `GRADE-GUARD 2026-12-30 02:55:52 CST name=memread28.job STATUS=CLEAN job_exit=0 exit=0 detail=job exit 0, no sub-step failed, every expected output has rows`.

Verdict, copied unedited from `/Volumes/SmarterWork/agent-work/shared-capacity/memread28/grade/end-2026-12-30/verdict.txt` (sha256 `60a034045c357d3e3075522bdab69d8fd5cda4a81291d02d1257645130d8f020`):

```text
P0  PASS           3fca7a9f6e448059d92d8c0e634a0f586ee6487e HORSE-FLAG-OFF VERDICT=CLEAN exit=0 (0 differences), 34254 decisions, set full, against main e2fe7a
P1  PASS           VPIP +0.03466 (+6.8 SE, 180 players), raise +0.00778 (+5.2 SE)
P3  PASS           guard self-check PASS, Hold'em cells failing: none; raw off arm = recorded action (judges nothing): all 91.3% (n 42861)
P2  PASS           too few to price; with a person: changed 72, priced 9, mean 0.09645893809318314 se 9.127705441020534; without the largest hand: mean 8.763988095238096; Horses only: priced 5 mean 13.080000000000002 se 13.552837341309752
P4  PASS           changed 95: bets and raises on 42.1%, off 36.8% (the law half is in LAW.txt)
P5-P8 PASS           3fca7a9f6e448059d92d8c0e634a0f586ee6487e 19 passed of 19: server/src/engine/opponentKnowledge/holdemThinViewBandReadsThePlatformRecord.law.t
VERDICT: MET
```

- Graded-Code: sha256 77dd3a6b771495e62bfb5c55fbe577211aa0bfc869c8bb12ce75c4f5faad2be0; files server/src/engine/opponentKnowledge/thinViewBandRead.ts, server/src/engine/opponentKnowledge/thinViewBandReadReceipt.ts, server/src/engine/HorseMind.ts#HorseMind.thinViewBandReadOf; graded 2026-12-30 on 3fca7a9f6e44

All three graded decision items above (and the static consumer declaration `server/src/engine/opponentKnowledge/consumers.d/holdemThinViewBandReadsThePlatformRecord.json`) hash identically (`77dd3a6b7714...`) on graded build `3fca7a9f6e448059d92d8c0e634a0f586ee6487e` and on `origin/main`. In shared callers after `3fca7a9f6e44`, `HorseMind.bandFor` gained only a downstream `else if` branch for default-OFF `opponentPreflopReadsStartFromHisSharedRecord` (#15039, unreachable when `thinViewBandReadsPlatformRecord === true`), and `decisionOpponentKnowledge.ts` made `opts.prior` optional for other callers while `thinViewBandRead` passes `prior` explicitly.

Out-of-sample P1 1-step-ahead prediction breakdown (`/Volumes/SmarterWork/agent-work/shared-capacity/memread28/grade/end-2026-12-30/predict.txt`; 25,206 window hands, 85,530 thin-view Horse reads behind 18,222 person-hand predictions across 180 players, SE clustered by player):

- VPIP pooled: `+0.03466 +/- 0.00509` (`+6.81 SE`, `n = 18,222`, `180` players); cash `+0.04534 +/- 0.00934` (`+4.85 SE`, `n = 4,694`, `110` players); tournament `+0.03095 +/- 0.00530` (`+5.84 SE`, `n = 13,528`, `127` players); odd days `+0.03458 +/- 0.00546` (`+6.33 SE`); even days `+0.03476 +/- 0.00581` (`+5.98 SE`).
- Preflop raise pooled: `+0.00778 +/- 0.00150` (`+5.17 SE`, `n = 18,222`, `180` players); cash `+0.01229 +/- 0.00383` (`+3.21 SE`, `n = 4,694`, `110` players); tournament `+0.00622 +/- 0.00108` (`+5.77 SE`, `n = 13,528`, `127` players); odd days `+0.00880 +/- 0.00180` (`+4.89 SE`); even days `+0.00652 +/- 0.00154` (`+4.22 SE`).
- P2–P4 guard replay (`/Volumes/SmarterWork/agent-work/shared-capacity/memread28/grade/end-2026-12-30/chips/guard.txt`; `horse-memory-replay.ts --platform-rows`, `memory per-horse`, `42,861` NLH decisions, `6,827` NLH hands): `SELF-CHECK PASS` in all 4 NLH streets (preflop `+0.5% +/- 0.1`, flop `+0.3% +/- 0.2`, turn `+0.9% +/- 0.3`, river `+1.3% +/- 0.3`); `95` changed decisions (`72` vs people, `9` guard-valued at `+0.10 +/- 9.13 bb`, without largest `+8.76 bb`; `23` vs Horses only, `5` guard-valued at `+13.08 +/- 13.55 bb`, because most changed decisions are bet/check/raise transitions the guard does not price); bets and raises `42.1%` on vs `36.8%` off (`+5.3` points, P4 non-passive PASS). Supporting code receipts: `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/job/P0.txt` and `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/job/LAW.txt` (`19/19` law tests PASS, relative cost `1.00x–1.03x <= 1.10x`).

### Live 60+ Hour Shadow Watch (Audit #306, 2026-12-30 to 2027-01-02)

Per `LEAD-25` ruling and pre-registered `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/memread28/WATCH-BARS-MEMREAD28.md` (`W1`–`W3`), `holdemThinViewBandReadsThePlatformRecord` entered watch-only `shadow` at audit `#306` (`2026-12-30T18:26:21Z`) for `60+` hours (`>= 48h` minimum, spanning multiple three-hourly engine cutovers and worker boots):

- **W1 safety & zero acted leak (PASS):** `horse-option-shadow-watch.mjs` returned `VERDICT=CLEAN` across the `27,931` post-hardening (`>= 2027-01-01T03:15:00Z`) re-decisions (`75,402` total re-decisions and `19,477` person hands at the 60h read; `84,844` total re-decisions and `23,315` person hands across `90` workers / `17,781` flush receipts through `2027-01-02T07:02:16Z`): `0` option self-disable breaker trips (`breaker(self_disabled, this option)=0`), `0` acted leaks, `0` `redecide_failed`, `0` `unencodable`, `0` `horse_error_log` errors attributable to `thin_view_band_read`, `0` attributed `major_gc`, and `0.01%–0.03%` (`10 / 43,977` stage re-decisions) over `100 ms` (`< 1.0%` ceiling).
- **W2 NLH scope & platform-record attachment (PASS):** All stage re-decisions (`16,959` `nlh_cash` + `27,018` `nlh_tournament`) occurred strictly in NLH cash, NLH Lightning, and NLH tournaments (`0` Omaha or short-deck disagreements).
- **W3 people sample & direction accounting (PASS):** Reached `19,477` person hands at the 60h read (`23,315` through `07:02Z`, `> 38x` the `>= 500` requirement), with `0.16%` bounded disagreement rate (`133 / 84,844` overall, `62 / 23,315` person hands).

## Replay

Machine-read (`README.md`, "The Replay row"); written by `server/scripts/audited-decision-replay.ts --row on` and copied unedited (archived in `/Volumes/SmarterArchives/agent-evidence/extreme-archive/plo-lead29-memread28-replay-20270102/`).

- Replay: fixed 1; newlyWrong 1; changed 18; unchanged 2716; unjudged 16; set HVH48-D Hold'em cash vs people 48h (platform rows); scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 2734 of 3891; memory per-horse
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2734; unjudged 0; set HVH48-D Hold'em cash vs people 48h; scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 2734 of 3891; memory per-horse
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 full (platform rows); scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 6075 of 7657; memory per-horse
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 6075; unjudged 0; set HVH-TRN2 restricted (platform rows); scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 6075 of 7657; memory per-horse

What these rows are. Replayed on `origin/main` `1af264ba669` with production's switch rows (`auditMax 307`), seeds `1, 7, 42`, `solver-store`, `push-fold-charts`, `runtime-settings`, and per-Horse observer memory (`--history` + `--observer-boots`):

- `audited-node-option-replay.ts` without `AsOfOpponentMemory(..., { platformRows: true })` leaves the shared per-game/format platform rows empty (`changed 0` on `HVH48-D`, second row). With `{ platformRows: true }` enabled (matching `horse-memory-replay.ts --platform-rows`), `HVH48-D` Hold'em cash (`2,734` of `3,891` nodes) changes `18` postflop decisions (`4` more aggressive, `14` more passive, `7` resizes, `0` illegal, `0` refused, `0` errors: `1` fixed, `1` newly wrong, `16` unjudged), and `HVH-TRN2` Hold'em tournaments (Dec 1–9, 2026, with real recorded engine boots and `--bounty-asof`, `6,075` of `7,657` preflop nodes) changes `0` decisions (`0` fixed, `0` newly wrong) on both `full` and `restricted` because preflop tournament decisions are governed by push/fold charts and preflop tables rather than postflop band sampling.
- Limits of the November/early-December audit packs: `HVH48` (Nov 18–19, 2026) predates `engine_lifecycle_logs` boot recording (`2026-11-20T08:08:04Z`, so `ReplayObserverMemory` runs in single pre-boot `epoch -1`) and lies prior to the Dec 21 population-prior fit cutoff (a pre-boot diagnostic on `HVH48-E` without boot restarts or recorded `tournament_brain_context`, `2,224` non-bounty nodes, `3,132` `bounty_figures_missing`, moved `13` postflop nodes: `0` fixed, `2` verdict-only newly wrong, `11` unjudged). The unseen Dec 25–30 forward grade above (`42,861` NLH nodes with real boots, per-Horse memory, `platform-rows`, and `hud-asof`) carries the out-of-sample evidence.

## Tests

`server/src/engine/opponentKnowledge/holdemThinViewBandReadsThePlatformRecord.law.test.ts` (`19/19` passing: the read, the band, one owner per read across all memory options, every opponent alike, whole decisions, route-trail cap, rule receipts, 20+ bb calls < 3 bb all-in, and settled relative cost `<= 1.10x`); `server/src/engine/opponentKnowledge/aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts` (the consumer declaration).

## Watching It After The Switch

- **Before and after `on`:** Run `node scripts/ops/person-vs-horse-results.mjs --split-at <switch_utc>` and, at `+3h`, `node scripts/ops/horse-exploit-report.mjs --split-at <switch_utc> --since <24h_before> --gate`.
- **Off trigger (immediate `on -> off` rollback via `node scripts/ops/horse-option-switch.mjs set holdemThinViewBandReadsThePlatformRecord off --rollback ...`):**
  1. `+3h` `horse-exploit-report.mjs --gate` exits `1` (realised-cost regression or bluff-exploitability jump in NLH cash or NLH tournaments);
  2. Decisions carrying `thin_view_band_read_moved` against people fall below `0` by more than `2 SE` once `>= 50` person-present moved hands accumulate (or cumulative net loss reaches `-300 bb` against people on moved hands);
  3. Any `thin_view_band_read` receipt fires outside NLH cash, NLH Lightning, or NLH tournaments, or alongside an own-row (`>= 8` hands) band read on the same opponent; or
  4. Any `horse_error_log` spike or decision fallback (`HorseBrainDecisionRefused` / `policy_graph`) is attributable to `thin_view_band_read`.

## Off Status

- Off status: ready. Graded 2026-12-30 (VERDICT: MET, P0 to P8 PASS) and completed 60+ hours of CLEAN watch-only shadow since audit #306; awaits independent reviewer ACCEPT recorded in ca_horse_option_switch_evidence before switching on.
