# House money is reported for every club, not only Midway

**Seen.** At 01:44Z on January 1 a guaranteed event in a standalone club finished short. The club treasury paid 2.30 toward its guarantee of 5. No `Tournament.guarantee_closed_with_house_money` report was raised. Found while working alert 466824.

**Why.** Each cycle lists the clubs to check by their open guaranteed events. An event leaves that list when its prize pool is final, and the report can only be made after that. Midway is always on the list. Any other club was read only if it happened to have another guaranteed event open.

**Measured.** It was the only event with house money in the 21 days to January 1.

**Fix.** The report has its own list: clubs whose guaranteed events became final in the last twelve hours. The query took 2 ms on production.

**Unchanged.** Which clubs get Horses, the rescue, and the other two guarantee warnings.

**Stays fixed.** `server/src/services/houseMoneyIsReportedForEveryClub.test.ts` runs the scheduled cycle against a club with one closed event.

Engine change: live after the next certified cutover that carries it.
