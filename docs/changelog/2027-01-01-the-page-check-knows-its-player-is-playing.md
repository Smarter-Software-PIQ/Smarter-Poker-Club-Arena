# The page check knows its player is playing

**Seen.** Club Pages After Publish 53135410626 failed: as a player on a phone, `/diamond-games` and `/crossing` "left the club" for a poker table, and three other pages had a failed request (alert 467219).

**Cause.** The pages are fine. This check and the Standalone Club Certification sign in as the same test player. The certificate (run 53135652142) seated that player in Heads Up games at 12:19:53Z and 12:20:27Z while the check was opening pages, and the app rightly opens a player's table wherever he is.

**Fix.** When a page has a fault, the check asks whether its account was at a table during the visit. If it was, those pages are "could not tell": not a pass, not a failure. The next publish opens them again. A fault seen by an account that was not playing still fails the run, and so does one where the question cannot be answered.

**Why not one queue for both.** GitHub keeps one waiting run per queue. A publish could then drop a waiting certificate.
