# Mystery Bounty: invitations lead somewhere, and a Free Buy can win the seat

**What was wrong.** The December 27 reminder told 11 people; none opened it or entered. It left at 5:11 PM, opened the 100 chip event for people holding less than 15 chips, and reached one phone. Enrolling a phone stores marketing off, so 53 tournament players with phone alerts on could not be reached and had never been asked.

**What changed.**

- `20261228153507`: a player's own choice about tournament invites (`fn_tournament_invites`, `fn_set_tournament_invites`); the reminder leaves at 3:31 PM and opens the event, the next satellite or the next Free Buy, whichever the player can pay for; a note at noon after a first Mystery Bounty; two platform-admin counts (`fn_mystery_bounty_message_results`, `fn_add_on_heads_up_results`).
- `20261228154102`: the best finish by a first-timer in the Midday and Afternoon Free Buy wins a seat, from the Midway Union promo wallet, at most two a night.

**Found while measuring.** The reminder's audience query was one plan change away from failing. Written with EXISTS, the planner sometimes turned it into a read of all 3.4 million tournament entries: 11.7 s on December 28, with the job stopped at 15 s. It is now an aggregate over each player's own entries (0.9 s), and the law refuses the old shape.

**Proof on production, rolled back, December 28.** 149 people would be told (100 to the Afternoon Free Buy, 45 to the 4:00 PM satellite, 4 to the event). A seat was awarded and used: 100 from the promo wallet to the ticket to the event, the winner's own 1.09 chips unchanged, one notice.

**January 1, 2027.** The nightly event is now 25 chips with 10,000 guaranteed, so a seat costs the promo wallet 25, at most 50 a night. Nothing here names a price: each is read from the event.
