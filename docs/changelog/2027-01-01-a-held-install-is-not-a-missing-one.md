# A Held Install Is Not A Missing One

**Seen.** The hourly audit reported "MERGED BUT NOT LIVE" on January 1, 2027, at 1:19 and 2:19 PM Central.

**Cause.** #15748 merged at 1:24 PM. Its sender held the file until 4:10 PM so that the 4:00 PM engine certificate would still match production. That hold has existed since November. The pull request form of this check was taught to wait; the hourly form was not, so it went red on correct behaviour, and a red that means nothing hides one that does.

**Now.** Before it accuses a file, the check asks GitHub whether the run that sends it, or the run that installs it, is still open. If so it prints which one. A finished run, no run, a run older than seven hours, or a GitHub that does not answer leaves the audit red, as before.
