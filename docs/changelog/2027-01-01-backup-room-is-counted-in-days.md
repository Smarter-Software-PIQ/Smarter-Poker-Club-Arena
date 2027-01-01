# Backup Room Is Counted In Days

**Seen.** Issue #14935 said "less than a week of room left for the file backup" every night from December 28. Free space was 71 GiB on December 29, 30, 31 and January 1.

**Cause.** The reading compared the room with everything uploaded in the last 7 and 30 days. Academy films added 178 GiB on December 27, 28 and 29, then stopped. A total remembers a finished upload until it leaves the window, so the alarm was critical for a week and would have stayed a warning until January 28.

**Now.** The reading is days of room at the present pace: the largest of the last three days, the middle day of the last thirty, and 1 GiB a day. December 28 still reads critical the same night. January 1 reads enough room. A host that fills for another reason still warns at 30 GiB and turns critical at 7.

**Not done.** No larger disk was bought, no file was deleted, and the 40 GiB floor is unchanged.
