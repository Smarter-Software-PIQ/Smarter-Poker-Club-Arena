# The Guide To Horses

2027-01-02. Club Settings, Horses. The section had two switches, two limits and one paragraph. An owner deciding whether to lend the club's own chips could not read which tables Horses come to, how soon, or what off does.

**What it does.** "How Horses Work" folds under its own key in the section: what they are, whose chips, where they play, the two limits, turning them off. A "?" bubble was tried first and covered the setting it explains at 393px.

**Found while checking each sentence.** Horses come only to blinds of 1/2 or less in Hold'em and Omaha (5/10 in fixed limit, 0.50/1 in everything else). Nothing on screen said so, and an owner with a 2/5 table would have waited for nobody. The guide says it.

**Seven days.** The screen reads `lost_7_days`, `limit_days`, `owner_max_chips` and `may_raise` when the database sends them and describes that rule; until then it describes the rule that is installed. Three new reasons for Horses being off have their own words.

**Why it cannot drift.** `tests/the-horses-guide-says-what-the-database-does.law.test.ts` reads the newest definition of each function that decides.
