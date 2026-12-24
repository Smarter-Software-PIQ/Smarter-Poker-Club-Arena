# The pages behind the Promotions cards say only what they have read

An audit of every page a Kings Club Promotions card opens. Five defects, each fixed where it was made.

- **Rakeback ignored the club in its link.** The page is on the list of pages that are about one
  club, so every menu and card sends `?club=`, but it never read it: a player in two clubs saw both
  added together with nothing saying so. It now reads that club only and says "This Club", or "All
  Clubs" when none is named. A club that cannot be found is an error, never a wider answer.
- **The Bad Beat Jackpot dialog printed 0 before it had read the pool.** It started its figure at
  zero, and the shared pool feed reported a failed read to the error log but not to the screen. The
  dialog said "0" and "No Jackpot Pool For This Club Yet" while loading and after a failure. It now
  says Reading, then the figure, or Unavailable.
- **The invite dialog counted unverified friends as verified.** With no summary it put the total of
  invited friends in the verified figure of the agent goal. The goal now shows only when the summary
  has been read, a summary that could not be read says so with Try Again, and a refresh that fails
  keeps the last figures.
- **One failed minute took every badge off Achievements.** The page rereads each minute and any
  failure replaced the loaded badges with an error. The badges stay.
- **One failed refresh took the Bankroll Challenge progress off its page.** Same cause, same fix.

Nothing is paid, claimed or settled differently, and no database object changes.
