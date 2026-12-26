# An owner alert names its game (2026-12-25)

**What the owner saw.** "TABLES HAVE STOPPED DEALING / 1 MTT(s) past their start time and never started", three times in one day, with no name, no reason and a link to the lobby. It was Satellite Into Sunday 200 Deep Stack (`4522f699`); why it could not start is fixed by #14513.

|             | Why it broke                                                                                                                | Fix                                                                                                                                                           | What keeps it fixed                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The message | The page forwarded a metric's summary. A metric carries a count, not a name, and one title covered every alert of the kind. | `ca_owner_alert_subject` reads the metric's own population and names each event or table, its club, how long, who is in it and why. The link opens the event. | The migration's probe and the law fail if an alert that pages as `dealing` has no subject. |
| The repeats | Each three-hour engine cutover cleared and re-raised the alert, so the same event was sent again.                           | The same set of events waits for the 12 hour reminder. A different event is a new message.                                                                    | A PostgreSQL test replays a cutover.                                                       |

**If the name cannot be read,** the page still goes out with its old summary. The test proves that too.

**Unchanged.** Which alerts reach the owner, the cooldowns, and the bell title (the push guard and the World Hub route by it).

Review, 2026-12-26: a held repeat no longer restarts the three-hour quiet period, so a different outage right after it
still reaches the owner. An event that was not in the last message is sent at once, and another outage's message no
longer makes the old event news again. All three are replayed in the PostgreSQL test.
