# Finish the source transfer before asking for qualifier settlement

Nightly 35K satellite c971e55c reached its sixteen qualifiers while a table break still owned a running source. Parking the dealer did not transfer its roster. Two settlement calls hit F06_SOURCE_EXCLUDED three seconds apart, and the tournament completed ten seconds later.

After parking and the second authoritative read, the qualifier stage now sends an outstanding source to the balance stage with the boundary held. Acknowledgement removes the source from the manager's map. A stale map cannot prevent the database from answering beyond the existing contention limit. A racing exclusion still reaches balance and counts toward the same limit. A persistent exclusion still pages. Unrelated receipt failures still page at the first repeat.

The tests exercise both source states, acknowledgement, stale ownership, an exclusion racing the read, and a different refusal with the same SQLSTATE. The database remains the sole settlement authority. No migration or replay.
