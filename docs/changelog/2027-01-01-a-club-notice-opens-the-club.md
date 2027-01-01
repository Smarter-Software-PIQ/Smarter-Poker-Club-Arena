# A Club Notice Opens The Club

**Broken.** Tapping "Weekly Rakeback Received" in Club Arena's notifications left the app and showed World Hub's "Venue Not Found". The "Promo-Only Heater" notice to owners opened this app's "Page Not Found" first, and only then, for a club that has a name address, the club.

**Why.** The database functions that write those two (`smarter_private.weekly_payout_finalize`, `fn_ca_promo_only_heater_scan`) store `/club/<id>` and `/hub/club-arena/club/<id>`. A club lives at `/clubs/<id>` here; `/club/<id>` is World Hub's page for a card room. The route checker reads links in this app's own code, and nothing read the addresses other writers store. The tap was decided by the same code copied into three files.

**Now.** `notificationArenaRoute` in `src/lib/notificationDisplay.ts` is the one answer to "where does this notice go", and all three ask it. A notice that names its club in `data.club_id` opens that club, including the notices already in players' lists. A card room's page still opens in World Hub. The list of this app's pages also gained `/chip-review`, which it had missed.

**What keeps it.** `tests/unit/notificationDisplayAndRouting.test.ts`: both stored forms, a card room, the three files, and every first word of a route in `src/App.tsx`.

**Not done.** The two database functions still write the old form. One of them pays the weekly rakeback, so it is left to the money lane. World Hub's own bell still opens the card room page for it.
