# 2026-12-10 Security: card integrity audit (lane W1-B)

## What was audited

Shuffle and deal (PokerEngine Deck, CryptoRandom, HandController, run-it-twice,
rabbit hunt, recovery snapshots), every hub frame that can carry a card, the
HTTP resync, the horse decision firewall, the client for dealing remnants, and
the database surface (supabase_realtime publication, RLS and column grants on
every card-bearing table, SECURITY DEFINER readers of hole-card tables).

## Defect fixed

**The Bad Beat near miss named mucked hands to the whole table.**
`detectBBJNearMiss` / `detectMiniBBJNearMiss` read the raw showdown set, mucked
losers included, and settlement broadcast the strongest qualifying loser's
`hand_name` as a `bbj_near_miss` hub event to every seat and railbird
("Bad Beat Jackpot: Four Of A Kind ... would have qualified"). In a cash game a
losing hand with chips behind is mucked by default, so a hand the table never
saw had its strength announced. `showdownFrame` already withheld a mucked
hand's name for exactly this reason; the near miss did not.

Root fix: both detectors skip any loser whose `mucked` flag is set, and
settlement now feeds them `showdownResultsWithMuckRuling()` (ServerTableEngineBase),
the showdown set with `mucked` set by the table's own `isMuckedAtShowdown`
ruling (voluntary shows included). The `bbj_near_misses` row is no longer
written for a mucked hand either.

Pinned by `server/src/engine/theDealIsSecretAndUnbiased.law.test.ts`, which also
pins the secure shuffle, the no-hole-card snapshot, the owner-only resync, the
horse firewall and the count-only rabbit-hunt announcement.

Engine change: ships through the certified three-hourly cutover.
