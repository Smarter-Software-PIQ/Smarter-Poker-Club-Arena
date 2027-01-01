# The page check's second look waits for the end of a break

Run 53182514399 was opening the club pages when the 13:00 engine update began. Two
pages were blamed for the engine's own 503. The check waits out a break before it
starts, but a run takes about twelve minutes, and its second look at a page that
failed could fall into the same break. It now waits for the platform to be open
before the second look too.

Guard: `tests/unit/standaloneClubPages.test.ts`.
