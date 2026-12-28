---
group: Heads-Up And Commitment (lead-28, 2026-12-27)
options: [omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay]
guards:
  [
    server/src/engine/anOmahaHeadsUpCommitZoneReadsTheStackInPlay.law.test.ts,
    server/src/engine/anOmahaHeadsUpCommitZoneReadsTheStackInPlayIsFast.law.test.ts,
  ]
---

### Heads-up, the Omaha preflop decision asked the Horse's own stack where the stack in play is what is at stake (option built default OFF 2026-12-27 by PLO lead-28 worker huopen2)

- Symptom (owner, 2026-12-27, a PLO heads-up match): "THE HORSE RAISED 180 CHIPS AND FOLDED TO A 520 CHIP SHOVE", and his order of the same day that the heads-up corrections apply to every game. The Hold'em form of the same fault is `docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md`.
- What the hands show (heads-up PLO4/5/6 tournament hands, 2026-11-14 to 2026-12-13, actions and stacks, a Horse first in on the button: 6,942): a re-raise over the Horse's open at 8 to 14 big blinds in play was folded to 47 times out of 59 by a Horse that covered the re-raiser (14 against people, 141 big blinds surrendered) and 20 times out of 76 by a Horse that was the short or level stack. At 14 to 20 in play: 64 of 73 against 42 of 67. Under 8 nobody folds (the re-raise is all in). Same price, same chips at stake; only the spare chips differ.
- Cause 1 (the gate that decides): `HorseLogic` V38, "the all-in call is arithmetic", prices a call that is not against an all-in only where `effCall38 >= player.stack * 0.4`: 40% of the Horse's OWN stack. A covering Horse that owes 360 with 1,064 behind (34%) is not priced; the same call from the short side (360 of 576) is. Unpriced, the decision goes to the commitment zone's fixed bar and folds.
- Cause 2 (the zone): `HorsePreflop` V25 takes its three shares on the Horse's own stack: `commitRatio = potRaiseCost / stack` (whether the hand is in the zone at all), `min(toCall, stack) / stack >= 0.25`, and `investedShare >= 0.28` (whether the chips already in buy the call).
- How it came to be: the zone (2026-08-28) and the price (2026-09-03) were written for a full table, where a Horse's own stack is what it can lose to the players behind. Heads-up there is one opponent and his stack caps the hand; nothing in either block asks how many are dealt in. `omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md` (plocommit28, the same day) found the same two rules from the price's side and wrote "the share is taken on the Horse's stack alone".
- Why it got through: the laws of both blocks deal level stacks or make the Horse the short one; no test and no replay put a chip leader against a short stack heads-up in Omaha.
- Fix (default OFF): `omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay`. In an Omaha high tournament hand (four to six cards) with exactly two dealt in, never a satellite, never All-In-Or-Fold, the Horse covering: the gate's 40% and the zone's three shares are taken on what is left of the stack in play. The price, the bar and the sizes are unchanged. Where `omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced` is on and the Horse's own raise was re-raised, that price owns the node and these reads stay the Horse's own (one owner per decision).
- Measured on typed stacks at the owner's node (12 hands, 5 sizes, 3 draws each): the short Horse calls 60 of 60; the covering Horse folds 38 and re-raises 20 without the option; with it, it calls 59 and is call 2, fold 1 at one spot (the price samples its equity).
- Not built here, listed open: the cover-pressure share (`HorseLogic`, `toCall >= player.stack * 0.2 / 0.5`), the 14 big blind extension line before the flop (`HorseOmahaTournamentScope`), the commitment ramp of the opening ranges (`HorseTournamentPreflop`), cash.
- Not proven: that the calls win. The option is judged on results on real cards under bars hashed before any hand of the window (lane record `huopen28/BARS-OMAHA.md`).
- HARDENING. The law (who holds the spare chips does not turn a continue into a fold, with its RED arm; one owner per decision; a satellite, a third player dealt in, All-In-Or-Fold, cash, level stacks and the Horse as the short stack decide as before; nobody's identity is read) and the cost law.
