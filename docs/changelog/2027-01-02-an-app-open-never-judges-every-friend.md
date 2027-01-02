# An App Open Never Judges Every Friend An Agent Invited

**What people met.** Opening Poker Arena reports the device and, in the same call, pays sign-up chips or an invite reward
that was waiting. For owners, agents and staff with many invited friends the call ran into its time limit: 782 times in
the day to January 2, 2027, 9 AM Chicago, 648 of them one person's. Nothing in the call was kept, and each failure kept
the database busy for the whole limit.

**Why.** `midway_referral_settle_inviter` judged every friend the caller had ever invited. These accounts can earn nothing
from that reward, and the judgement says so, but only after all its other reads. One owner has 396 friends: 30 seconds.
The function was written on December 21 for players with a few friends. On January 1 the own phone rule
(20270101074500) added the question "who else used this device" to every judgement, asked by `lower(device_id)`, for
which the table had no index, and a slow call became one that never finished.

**What changed.** An account that can earn nothing is answered first, by the rule the judgement itself uses. The device
question has an index. Nobody's reward, bonus or refusal changes.

**What keeps it from coming back.** `tests/unit/anAppOpenNeverJudgesAnAgentsFriends.pg.test.ts` runs the old function (40
friends judged, nothing paid) and the new one (none judged; a player with two friends is still paid for both).

The same device question made the Trivia schedule fail 1,251 times that day; #5520 in World Hub asks it once a page
instead of 42 times, and this index serves it too.
