# holdemTournamentShortHandedBlindsReadTheOpener: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261210123221_horse_option_register_short_handed_reads_opener`. **Evidence NOT MET** for switch-on until its one grade is recorded below (the real-hand bars run on the fixed slice Dec 10 5:34 AM to 6:00 PM Chicago, at or after 6:00 PM).

Built 2026-12-10 by PLO lead-17 worker nlh-hu2 (branch `agent/plo-lead17/nlh-hu2`, stacked on `agent/plo-lead17/nlh-hu`, PR #13086). The successor of `holdemTournamentShortHandedBlindsArePriced` (graded once, Evidence NOT MET; its code stays as the record): the same nodes and the same price, with its two failures fixed at their source.

## Causes (verified at the source)

- **A tight opener was read as wide.** On the predecessor's premiums-only opener card (`human_hu_short_handed_blinds_vs_premiums_18bb`, 2,000 pairs; the persona opens 166 of 2,000 small blinds, 8.3%) all 70 priced heads-up big-blind nodes had no exploit read at all: `HorseMind.opponentRead` returns null unless a statistic is engaged, and `rfi` engages only on the high side (`EXPLOIT_SIDES`), so a tight opener never produces a read. Every node priced against the population's 56% open width at 18bb. The predecessor's post-grade guess (a shrunk posterior's ratio to the envelope) was not the path: the read never existed.
- **The three-handed small blind over-jammed.** The predecessor turned the engine's fold into a jam wherever the jam beat folding, at every depth; past the jam-or-fold depths the open beats the jam (fold 33% to 8% at 12-20bb on its grade slice, n 12).

## What It Does

Inside `HorseHoldemTournamentRaiseDefenceWiring`, at the predecessor's place (after the raise-defence options, blind defence and the re-jam call):

- (a) two dealt, the big blind facing the small blind's one non-all-in raise at any depth: the predecessor's priced fold / call / jam, with the opener's width read from his own raw record of opens (`HorseMind.openRecordOf`, rfi / rfiOpp): the population width at the depth (`HU_OPEN_RAISE_SHARE`, each player counted once) is the prior, and his own rate replaces it once it is more than two standard errors (binomial at the population share, on 10 or more opportunities) from it.
- (b) three dealt, the small blind first in: the engine's fold becomes the jam only at depths up to the crossing where the repo's chip-EV equilibrium of the open / defend / re-raise game (`HorseHoldemTournamentRaiseDefenceSolved`, small blind first in against one big blind) has its jam mass fall below its open mass at the node's ante (the smaller crossing of the two solved open sizes: 10.9bb with no ante, 14.75bb at a 1bb dead ante), only for classes whose solved jam share exceeds their solved open share there, and only where the live jam beats folding.

Pure arithmetic, public actions and the Horse's own cards only, no random draw. Receipts `holdem_tournament_short_handed_ro_*`. Off: byte-identical in every state of the other options, the predecessor included.

## Evidence

Bars hashed before any bar run: `plo-lead16-01BNteGa/nlh-hu2/BARS.md` (sha256 `79712215...c911f6`; nlh-hu's thresholds unchanged). Run at build time (Dec 10, 6:40-6:50 AM Chicago), all PASS:

- Flag-off: 0 differences on 14,206 replayed nodes x 7 option states (the predecessor included), base `b25b21ac83` vs build `4cf9a10a9b`; repo horse-flag-off-check 0 of 7,136, exit 0.
- Simulated opponents (2,000 pairs each, bb/100 A - B): the top-10% opener -0.26 +/- 1.35 (10bb), -0.59 +/- 2.25 (18bb), -1.88 +/- 3.39 (30bb), where the predecessor lost 9.02 +/- 2.73 and 11.62 +/- 4.60 at 18 and 30bb; the every-button min-raiser +11.54 +/- 4.96, +7.21 +/- 7.56, -21.56 +/- 12.40.
- Sparring mirror: heads-up 18bb +11.99 +/- 6.14, 30bb +33.39 +/- 8.36; heads-up 10bb and three-handed 15 / 25bb inert.
- Speed: per decision p95 0.207 ms, max 0.79 ms; option / base median 1.22, p99 1.53 (2,916 nodes, median of 5).
- Laws 11/11; mutations (no two-standard-error gate; the crossing never taken) each fail a law.

Pending (Evidence NOT MET until then): the real-hand bars on the fixed unseen slice Dec 10 5:34 AM to 6:00 PM Chicago, run at or after 6:00 PM by the lead's follow-up (`nlh-hu2/GRADE-PLAN.md`).

## Replay

- Replay: NOT RUN (the committed audited-decision scorer has no tournament adapter; the option's grade is the lane real-hand replay and the league cards)

## Tests

`server/src/engine/aHoldemTournamentShortHandedBlindsReadTheOpener.law.test.ts` (off identity in every neighbouring option state including the predecessor, cause (1) and its fix with the exploit read null, the two-standard-error gate, cause (2) and its fix, the crossing checked independently against the solved grid, stand-aside after the raise-defence options, determinism, cost, no unshown card). League development cards `hu_holdem_tournament_short_handed_reads_opener_{10,18,30}bb`, `human_hu_short_handed_reads_opener_vs_{minraise,premiums}_{10,18,30}bb`, `sng3_holdem_tournament_short_handed_reads_opener_{15,25}bb`.
