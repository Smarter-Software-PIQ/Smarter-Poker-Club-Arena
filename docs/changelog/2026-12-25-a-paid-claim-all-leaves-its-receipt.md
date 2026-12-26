# A paid Claim All leaves its receipt, and the tournament check keeps its filter

**Seen.** Post-Deploy E2E 51870854606 (6:28 PM Chicago, December 25) failed twice for causes in the repository.

## Daily Missions

- **Why.** When the first reward is larger than the room left under the day's activity cap, Claim All pays diamonds but finishes no reward. The page wrote `claim_all_succeeded` only for a finished reward, so a claim that paid left no health receipt. It depends on which missions were dealt, so it came and went.
- **Fix.** Diamonds paid is a success, and the receipt says how many rewards finished. Nothing about the payment changes.
- **Stays fixed.** `tests/unit/claimAllPaysPartOfOneReward.test.tsx` fails on the old page.

## Tournament buy-in

- **Why.** Every sweep shard signs in to one account, and the lobby filter is saved on the account. The page opened on Upcoming, the check saw it chosen and did not click, and then the page showed the Live Now another shard had saved. The page was right.
- **Fix.** The check chooses its filter, as a player does. A choice made before the saved one arrives wins.
- **Stays fixed.** The case in `tests/e2e/support/tournamentLobbyActionCases.ts` runs in the required lobby chrome suite.
