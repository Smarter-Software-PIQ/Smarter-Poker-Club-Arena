# Post-deploy keyboard access and promo touch targets

The December 9 client browser verification on `bc3357af` exposed three product
defects. Evidence: [run 48344424736, attempt 2](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48344424736/attempts/2),
client job `148524169462`. This change repairs their owning components and
preserves the existing strict post-deploy checks.

## Timeout history

`MemberTimeoutReport` rendered a bounded, vertically scrollable ordered list
with no keyboard focus target. Its records contain text only. The list now
has one tab stop, an accessible name, and the workspace's existing visible
focus treatment. The row contents, range controls and access-dependent hidden
state are unchanged. A real-component regression tabs from the final range
control into a long history and confirms that empty or denied reports do not
expose a history target.

## Promo controls

The shared `promo-progress__retry` class had zero padding and no minimum
size. Browser hit testing measured the Check Promo Progress control below
the required thumb target. The actual button now reserves at least 44 pixels
in both dimensions in normal flow. Its existing text, underline, colour and
actions remain intact. Wallet, player-record and source-review callers all
receive the correction, including the short Retry label inside an error
paragraph. The component tests apply the owning stylesheet to those real
callers and verify the computed minimum; native hit testing remains the
responsibility of `tests/e2e/mobile-tap-targets.spec.ts`.

## Challenge cycle focus

Daily passes through `RewardGateway`; Weekly and Monthly render the legacy
dashboard directly. Moving between these branches replaces the dashboard.
The old keyboard handler attempted focus in one animation frame, while the
destination could still be loading. It could focus the outgoing tab or find
no tab, leaving subsequent End or Home presses outside the tablist.

An account-keyed route shell now retains the requested cycle across that
replacement. The destination tab's ref consumes the request only when the
actual route and selected cycle agree and its tab is mounted. It does not
create focus intent for ordinary bookmarks or pointer navigation, and the
account key prevents a pending request from reaching another player. If the
player chose another control while waiting, its focus is left in place. Daily
still performs the same reward gateway check before rendering the dashboard.
The direct-route URL, club query parameter, fragment and dashboard account
isolation remain in force.

The integration regression uses the actual route, legacy reward gateway,
dashboard loader, page and tab rail. Deferred read responses keep the target
unmounted until the old animation-frame opportunity has passed. It then
checks Arrow, End and Home through the settled destination and back through
the Daily gateway. Separate cases cover account replacement, a direct
bookmark, and a player choosing another control during loading.

### Hosted fixture readiness

[The first hosted PR run](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48413383888/job/148695044759)
failed the initial Daily-tab lookup after 1,082 ms, before any keyboard
transition. The DOM still showed the route's Suspense loading surface; the
other three cases passed after the module loaded. Fixture setup now awaits
the actual page import before starting the initial DOM query. The route's
lazy loader, real page, legacy gateway and all four focus cases remain
in use. No production source or timeout is changed by this followup.

All four cases pass with the updated fixture. As a negative control,
restoring the four original challenge-focus implementation files still
fails the Weekly focus assertion, with the other three cases passing.
The corrected implementation was restored before the candidate run. This
confirms that preparing the page module preserves the regression's ability
to detect the original remount defect.

## Delivery boundary

These are client changes using existing APIs. No engine replacement,
database change, new timer, retry loop or schedule is introduced. The
existing `production-club-members.spec.ts`,
`daily-challenges-accessibility-responsive.spec.ts` and
`mobile-tap-targets.spec.ts` assertions remain strict. Local component and
compiler evidence does not substitute for protected integration, client
publication or the final browser verification against the published build.
