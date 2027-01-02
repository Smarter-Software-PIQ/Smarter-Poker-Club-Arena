# A Stored Club Address Opens The Club

**Broken.** #15807 made this app open the club when a notice carried `/club/<id>`. A phone push had no such help: the push copies the stored address, `link` first and then `action_url`, and the phone opens it as it is. A tap on "Weekly Rakeback Received" opened World Hub's "Venue Not Found". 505 such notices were stored.

**Why.** Three database functions wrote the address by hand, each from memory of an older page. One is the fallback for every notice that names a club and no address, so each new kind of notice would have had the same fault.

**Now.** The fallback and the promo heater alert write `/hub/club-arena/clubs/<id>`. The weekly payout function moves money and was not changed: the trigger that already runs before a notification is stored turns the old address of the club that notice names into the right one, and the push is queued after it. A card room's page (`page_id`) is unchanged. Old rows were not rewritten.

**What keeps it.** `tests/no-function-stores-a-card-room-address-for-a-club.law.test.ts` reads the newest body of every function. `tests/unit/aStoredClubAddressOpensTheClub.pg.test.ts` runs the installed functions and the migration on a real PostgreSQL and reads what the bell and the phone get.

**Looked at and left.** `BlockService` ignores the answer when it ends a friendship after a block; the database ends the friendship itself in the same insert, so the player sees no difference. `FirstRunPushPrompt` listens for `profile-updated`, which only World Hub sends; it also reads again on every page change and on load, and the phone is verified on a World Hub page, so nothing is missed. `PushNotificationService.ts` is a retired stub that `src/services/index.ts` still exports and several tests import or mock.
