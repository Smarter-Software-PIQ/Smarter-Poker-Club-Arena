# A request lost by leaving a page is not a crash (2027-01-02)

Run 53249405767 (10:40 PM January 1, Chicago) called `/messages` broken on an iPhone, twice in a row, and it was not.
That address leaves Club Arena for the Messenger. While the next page is on its way WebKit sends nothing more for the
old one: each request is dropped at once and reported as `... due to access control checks.`, the same words it uses
when a server really refuses. The check read every one as a crash.

**How they are told apart.** Measured on WebKit 26 with two local servers. A refused request was sent, and fails with
the server's reason. A dropped one is never seen, or fails as cancelled. `crashWatch` in
`scripts/ci/standalone-club-pages.mjs` sets such an error aside only while another page is on its way and only when no
request to that address was refused. A page that stayed is never excused.

**The 404 on `/hud/table`.** Not a fault. The HUD is open to a short list of people, and the engine answers everybody
else who is seated with a plain 404 on purpose; the app stays quiet. The player's table was still open in the
certificate beside this check, so 31 pages asked. That one answer is now expected on every page. Any other status, or
any other address, is still a fault.

Pinned by `tests/unit/standaloneClubPages.test.ts`.
