# The Backup Pace Sees Uploads That Come Back

**Found.** Reading #15741 again the same day. The pace was the largest of the last three days, the middle day of the last thirty, and 1 GiB a day. An upload every week is in none of them on most nights: the middle day of the month is an empty one, and four days after an upload the last three are empty too. With 50 GiB a week and 32 GiB of room the reading said 32 days and "ok"; the next upload did not fit.

**Cause.** The change was proved against one finished upload, the films of December 27 to 29. Nothing tried uploads with gaps between them.

**Now.** A fourth pace: the thirty days without their fullest seven, per day. One upload, however large, falls out with its week, so the films still do not count for ever. Uploads that come back stay in: the same host reads critical at 32 GiB and warns at 100.

**What keeps it.** `test_the_room_left_is_judged_by_what_was_added` in `scripts/dr/test_storage_backup.py` holds the weekly upload, the single upload and the quiet host together.
