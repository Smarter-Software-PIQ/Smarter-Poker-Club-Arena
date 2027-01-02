# The Second Horses Switch

2027-01-02. Club Settings, Horses, gets a switch for Sit & Gos and tournaments, under the first one. It is drawn only when `fn_club_horses_state` answers `events_available`, so a club or a database without it sees the section as it was.

- It can be pressed on once Horses are on. Off always works.
- Its line says how many Horses are in events that have not started, how many are playing one, and why no more come: the limit, the bank, or no Horse free.
- With the switches off, a Horse whose event has started plays it to its end, and the section says that. It no longer says such a Horse finishes its hand and leaves.
- The guide stops saying "Never In Tournaments" where the switch exists, and says which events they enter and what off does to an entry.

The guide's law reads the events rules from the migration that brings them, from the commit that adds it.
