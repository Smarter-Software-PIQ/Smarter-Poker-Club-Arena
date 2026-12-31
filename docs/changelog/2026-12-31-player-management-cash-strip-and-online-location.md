# Player Management: a cash seat shows its figures, an online member shows where they are

Dan, 2026-12-31: "THE SAME WAY WE DISPLAY AND SHOW THE TOURNAMENT DATA ... WE
SHOULD ALSO SHOW THE CASH GAME INFO. HOW MANY CHIPS THEY HAVE, WHAT THEY ARE IN
FOR (TOTAL BUY INS)" and, for members who are only online, "WHERE THEY ARE AT,
LIKE WHAT WORLD HUB PAGE ARE THEY ON".

## What changed

- **Cash strip.** A seated cash player's table strip now carries four figures
  in the tournament strip's own cells: Stack, In For (the open cash session's
  baseline: buy-in plus every add-on and rebuy), Session W/L (stack minus In
  For, in the roster's win and loss inks) and Time Seated.
  `src/components/club/PlayerTableButton.tsx`, `src/lib/clubLiveSeats.ts`,
  reader `public.ca_club_live_cash_seats`, which reads through
  `ca_club_live_seats` so it can only answer for a seat the viewer is already
  listed.
- **Currently Viewing.** A member who is online and not seated shows a strip
  with the area and page their own client last reported, for example
  "World Hub · Trivia". The arena reports a plain label chosen from the route
  (`src/lib/presenceLocation.ts`, mounted in `PresenceHeartbeat`); nothing a
  player typed and no address is sent. Writer
  `public.fn_report_presence_location`, table `public.ca_presence_location`,
  reader `public.ca_club_online_locations` (owner of record: whole club;
  everyone else: own downline; only inside the five-minute presence window). A
  device with Messenger Active Status off reports nothing. A horse has no
  browser, so the reader supplies an ordinary arena page for it (CLAUDE.md
  10.5).

## Not in this change

The World Hub's own pages report through the same writer from the World Hub
repository; until that ships, a member browsing a World Hub page in its own tab
reads "Online" with no strip.

## Proof

`tests/unit/rosterLiveOrder.test.tsx` (cash figures, tones, a failed cash read
keeps every seat), `tests/unit/presenceLocation.test.ts`. Reader queries timed
against production read-only: 17 ms and 28 ms.
