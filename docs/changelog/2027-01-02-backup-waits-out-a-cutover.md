# The Backup Certification Waits Out A Cutover (2027-01-02)

Run 53296439386 certified 39bdb629 and reached its rehearsal at 7:01:08 AM Chicago, in the middle of the 7:00 cutover.
It asked the live engine which release it serves, once, was told 503, and refused the commit as
`serving_baseline_unknown`. Nothing was wrong with the commit; a refused one cannot be chosen for a cutover.

`serving_release` in `server/standby/standby-engine.sh` asks again every 15 seconds for up to 8 minutes, longer than the
break. It then rehearses against the release that is really live after the cutover. An engine that stays silent longer
still refuses the certificate. The other read of the live release, which decides which images may be deleted, still asks
once and deletes nothing when it gets no answer.
