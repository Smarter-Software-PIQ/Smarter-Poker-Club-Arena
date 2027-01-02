# The Seat Drawing Finds Its Events By Index

**Seen.** The first Mystery Bounty seat drawing, 9:40 PM Central on January 1, was cancelled at its 15 second limit. No seat was given and no chips moved.

**Cause.** It asks for every guaranteed Mystery Bounty ever played, and read all of `tournaments` (a million rows, 1.5 GB) to find them. The 0.7 seconds measured before release was with the table already in memory.

**Now.** Those events have their own small index. The law plays the real question on PostgreSQL and fails if it reads the whole table. The rest of the drawing takes 0.13 seconds on production.

**For next time.** A job that reads a table this size is judged by its plan, not by one timing.
