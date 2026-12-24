# New money rows land on one warm page (2026-12-23)

**What was wrong.** One event's add-ons are made one at a time, so a break serves only as many as commit in it. On
December 22 the Nightly 35K closed a 60 second break with 300 of 670 entries unserved. Ninety seconds helps, but at 146 ms
a purchase it still serves about 600.

**What a purchase was doing.** During the Morning Free Buy break on December 23 the purchase holding the event was
sampled 170 times: four fifths on CPU, one fifth waiting for the disk. A rolled-back purchase then counted about 43 index
pages that were not in memory. More than half belong to indexes keyed by an id made at random: `chip_ledger.id` alone keys
about fifteen receipt indexes. A random key falls anywhere in an index of up to 1.3 GB.

**What changed.** Ten money tables now make ids that begin with the time (`smarter_private.fn_time_ordered_uuid`), so new
rows go to the newest page of each index. On a real server 300 new rows changed 254 index pages before and 4 after. The ids
keep the version 4 shape several callers insist on. No row, amount, receipt or lock rule changes. Buy-ins, rake shares and
hand settlement write the same tables, so they gain too.

A statement's short reference shows its first eight and last four characters, because two records of the same minute now
share the first eight.

**Not yet proven:** the time saved on production. The migration takes a brief exclusive lock, so it installs in the 04:00
break; the next Nightly 35K is the measurement.
