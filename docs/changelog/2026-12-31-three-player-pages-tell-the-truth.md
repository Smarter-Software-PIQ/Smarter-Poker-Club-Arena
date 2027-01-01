# Three Player Pages Tell The Truth (2026-12-31)

Three fixes that sat in open pull requests (#6738, #12591 and #12607) for four to eleven weeks.

## The Mini Bad Beat Jackpot showed its two players swapped

**What happened.** The Previous Winners list and the jackpot hand page named the winner of the hand as the bad beat, and the player who took the 50 percent share as the hand winner. In each of the last eight minis (November 27 to December 31) the larger share went to the player shown as the hand winner. The money was always right. The mini's two hands were blank as well.

**Why it broke.** A main payout stores the jackpot's winner in `winner_user_id`. The mini payout was written later and stores the winner of the hand there. Both reads knew only the main shape, and no test read a mini row.

**The fix.** Both reads turn a mini row round once, where it is read, and take the hands from the payout's own record. No payout, row or grant changes.

**What stops it returning.** `tests/unit/theMiniJackpotNamesItsBadBeatHolder.pg.test.ts` pays one main and one mini on a real PostgreSQL and requires both to read the same way. The migration checks the newest real mini before it commits.

## An awarded custom avatar was not saved

**What happened.** Owner order, December 2: "When a player is awarded a custom avatar, it should auto save as their Custom Avatar that they can always change back into." An award writes `profiles.arena_avatar_url`. The gallery lists saved art from `avatar_unlocks`. Nothing wrote the second when the first was set, so a player who picked another portrait lost the art. One more player was awarded art after the order and holds no saved row.

**Why it broke.** The earlier awards were saved by a one-time migration. The act of awarding never saved anything.

**The fix.** A trigger on `profiles` saves the award in the same transaction. A browser edit saves nothing. The migration also saves every award worn today. It needs a short lock on `profiles`, so it installs in the 4:00 AM Chicago window.

## My Stats named the opponent from an anonymous table

**What happened.** At an anonymous table every seat is "Player N". "Your Nemesis" and "Best Against" in My Stats added up those hands per opponent and showed the opponent's name and portrait. The first anonymous table since those lists were built opened on December 30 and has dealt 77 hands.

**Why it broke.** The December 8 work closed the live table, stored hands and hand review. These two lists read hand facts, not hands, so they were not on that list.

**The fix.** `ca_player_nemesis` and `ca_player_nemesis_by_club` leave out hands from anonymous tables, from both the money and the hand count. Every other figure is the same.

**What stops it returning.** `tests/unit/anonymousTablesStayOutOfTheNemesisTotals.pg.test.ts` runs the production bodies on a real PostgreSQL, shows both lists naming the hidden opponent, installs the migration and shows they no longer do. The migration pins the body it replaces and the body it leaves.

## Not carried from #12607

The live table events it renamed were covered on December 8 by one alias book at the hub (`SeatAliasBook`). Its jackpot lists still return account ids beside a seat name, which hides nothing. No jackpot has been won at an anonymous table.
