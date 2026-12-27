# Horse hand reviews older than thirty days are removed

Reviews are kept 30 days. Their clean-up was cancelled in all seven of its last runs: to find 250 rows it joined 33.8
million certificates to 4.2 million reviews and sorted them, inside an 8 second limit. It ran once per engine start, so a
good day would have removed about 2,000 of 12,000 new rows. The table went back to September 12 and held 7.9 GB.

**Why nobody saw it.** The engine reports the error and carries on, and the table was believed to be compacted by its own
retention (`2026-12-05-horse-journal-cold-archive.md`).

It now walks the reviews by the index on the day played, 1,500 every two minutes, and remembers where it stopped. Hands a
person played have no certificate and stay, so a plain "oldest first" would have stopped at them for ever. The table's own
guard still refuses any review younger than 30 days or without a certificate. Before this, every reader was checked: the
trends read at most 30 days, the river measure 14, the daily audit one, and the long-term totals live in
`horse_review_rollup`. About 2.4 million reviews go over the first three days; the disk space is reused, not returned.
