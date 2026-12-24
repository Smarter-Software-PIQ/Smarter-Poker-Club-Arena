# The leaderboard buttons can be clicked, and a frozen Join answers

Three checks in Post-Deploy E2E failed on every release on December 23 (alert row 463404). Two found real defects.

- **Leaderboard.** The redesign (#14181) gave each row a bottom margin. The list library sizes itself from each row's box
  and leaves margins out, so the last rows ran 88px past the list and covered Rankings, My Clubs and Global. On a
  desktop, Rankings could not be clicked from Tournament Stats. Each row now sits in a slot that holds its margin.
- **Lightning.** Since #14064 the page could learn of a maintenance break just before it acted on Join Lightning, and
  then said nothing. It now gives the same refusal, with its time, that the database gives.
- **Daily Missions.** The check claimed every reward at once and expected all of them to be paid. A player with every
  mission complete is owed about 3,200 diamonds, and since #14118 one day pays at most 300. The check now follows the receipt: each
  reward is paid in full or named as held back, and a held-back reward stays in the vault.

The leaderboard check also asked for a button called Profit, which the redesign renamed Net Profit.
