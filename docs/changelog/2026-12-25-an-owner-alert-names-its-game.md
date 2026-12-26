# An owner alert names its game (2026-12-25)

**What the owner saw.** "TABLES HAVE STOPPED DEALING / 1 MTT(s) past their start time and never started", three times in one day, with no name, no reason and a link to the lobby. It was Satellite Into Sunday 200 Deep Stack (`4522f699`); why it could not start is fixed by #14513.

|             | Why it broke                                                                                                                | Fix                                                                                                                                                           | What keeps it fixed                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The message | The page forwarded a metric's summary. A metric carries a count, not a name, and one title covered every alert of the kind. | `ca_owner_alert_subject` reads the metric's own population and names each event or table, its club, how long, who is in it and why. The link opens the event. | The migration's probe and the law fail if an alert that pages as `dealing` has no subject. |
| The repeats | Each three-hour engine cutover cleared and re-raised the alert, so the same event was sent again.                           | The same set of events waits for the 12 hour reminder. A different event is a new message.                                                                    | A PostgreSQL test replays a cutover.                                                       |

**If the name cannot be read,** the page still goes out with its old summary. The test proves that too.

**Unchanged.** Which alerts reach the owner, the cooldowns, and the bell title (the push guard and the World Hub route by it).
