# A hung checkout never holds publishing

**What happened.** Run 51884711598 reached its last job at 8:41 PM Chicago on
December 25 and took the production lock. Its checkout, a download of 90,000
files that usually takes 30 seconds, stopped moving. The step had no limit, so
the job kept the lock for all of its 25 minutes. Runs 51885852396 and 51886596619
finished behind it, were replaced by newer ones and published nothing; players
stayed on the 8:10 PM client. Nothing on the origin had been touched.

**Fix.** Every checkout in the three publisher files now has its own limit. The
five on the way to players, and in the job that puts players back on the last
good client, get one fresh try when the first does not finish. The second is the
same checkout and its failure stops the job. In the usual case nothing changes.

The same day #14507 made that download about forty files instead of 90,000.
