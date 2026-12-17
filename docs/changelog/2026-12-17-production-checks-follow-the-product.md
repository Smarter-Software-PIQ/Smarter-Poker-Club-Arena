# Three production checks follow the product (2026-12-17)

Lane: club-arena-client. Post-Deploy E2E run 50031564626 (client 00414c44) failed two checks in its sweep, and run
50059581701 (and 50027390144, 49950091614 before it) failed the club channel check. Each is fixed at its cause, on the
side that was wrong, and pinned before merge.

## 1. The Tournament Lobby tab panel had no floor (product)

**What broke.** `tournament-watch.spec.ts` "a tournament felt opens its lobby from the top action bar" failed at
"the tab panel must have room to show a tab, on a phone as much as anywhere". The running event it picked was a 10 Chip
Spin; opened from its felt at 1280x720, the lobby stacked the next-game notice ("This Game Is Full And Already Started.
A New One Is Open Now."), the Diamond Spin plaque, the meta row, the terms line and IN PROGRESS + WATCH above the tabs,
about 500px, and the panel kept under 150px. The same run on an MTT passes, so the check went red only on whichever
event production happened to be running.

**Cause.** `src/pages/tournament/TournamentDetails.css` gave the shell's one growing panel `min-height: 0` and the
header `flex: 0 0 auto`: whatever the header grew to, the panel paid for it. The 2026-11-28 fix for the same assertion
(the one-row tab rail) left that shape in place, and its pin
`tests/e2e/css/tournamentLobbyTabPanelHeightCases.ts` hid it by giving its fixture header an inline `flex:none` and a
fixed 312px height, so the case could only measure a header of the size it chose. The header has since grown: the
next-game notice (#11772, 2026-11-22) shows on a started Sit and Go or Spin, and the event artwork and actions
(#13474, 2026-12-16) made the plaque taller.

**Fix.** The panel keeps a floor (`min(220px, 45%)` of the shell) and, when the column is short, the header is the band
that yields: it shrinks and scrolls inside itself, so every header control stays reachable and the tabs, panel and
footer stay on screen. A header that fits changes nothing.

**Pin.** The CSS Beats case now carries its header height as content and lets the real stylesheet stack decide, adds
the measured Spin header with its notice at 375x667 and 1280x720, and asserts the footer stays on screen and the
header's last control can be scrolled to and tapped. Measured: before the fix the Spin cases gave 6px (375x667) and
the plain 375x667 case 191px; after it all five pass.

## 2. "View Game opens four spectator games" needed four live cash games (spec)

**What broke.** The case threw `PRODUCTION_LACKS_FIXTURE cash/4+live-games/running: the cash catalogue lists 2 live
cash game(s) and the proof needs 4`. Production volume is low on purpose (owner decision), so the proof certified
nothing for days; in 50031564626 its non-verdict was also swallowed into the sweep's red because the tournament case
failed beside it.

**Cause.** The spec demanded a fixed four, pinned by the 2026-12-04 law
`tests/the-phone-lobby-spec-reads-the-streamlined-chrome.law.test.ts` (`proveCashGameCountAbsence(4, ...)`), while what it guards, opening spectator games
beside a lobby page that is never lost, holds on two.

**Fix.** `spectatorGameTarget` (`tests/e2e/support/productionFixture.ts`) opens every live cash game the client's own
catalogue reports, up to the four-page cap (`MAX_TABLES`) and never fewer than two. Fewer than two is still a proved
non-verdict, a lobby that shows fewer than the catalogue holds is still `SELECTOR_MISSED_FIXTURE`, and an unread
catalogue keeps the cap so it stays `FIXTURE_ABSENCE_UNPROVEN`. The tab count becomes `target + 1`. No game is opened,
closed or created on production; the title is unchanged because the release certificates name it.

**Pin.** The law test pins the derived target, its bounds, the cap against `MAX_TABLES`, the verdicts at the floor,
and refuses any `production-*.spec.ts` that asks `proveCashGameCountAbsence` for a fixed count above two.

## 3. The club channel proof opened its sockets from about:blank (spec)

**What broke.** `production-club-channel-lifecycle.spec.ts` failed with `Channel open failed at state.socket.onerror`.

**Cause.** The spec opened `wss://engine.smarter.poker/ws/channel` from `about:blank`, whose opaque origin sends
`Origin: null`. Since #13139 (2026-12-11, `server/src/transport/upgradeOrigin.ts`) the engine refuses a browser
upgrade from an origin that is not ours with a pre-handshake 403. Measured live: `Origin: null` 403,
`Origin: https://smarter.poker` past the origin check. The engine is correct (cross-site WebSocket hijacking guard);
players were never affected.

**Fix.** The spec opens its sockets from `CHANNEL_TRANSPORT_PAGE`
(`tests/e2e/support/engineSocketTransportPage.ts`), the static `build-info.json` on smarter.poker: the app's origin,
no app code, CSP connect-src admits `wss://*.smarter.poker`.

**Pin.** `tests/unit/engineSocketSpecsOpenFromAnAdmittedOrigin.test.ts` checks the page's origin against the engine's
own `upgradeOriginAllowed`, and refuses any e2e file that opens a raw engine socket from about:blank or without the
shared page.
