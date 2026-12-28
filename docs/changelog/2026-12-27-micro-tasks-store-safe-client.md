# 2026-12-27 — Micro Tasks client uses the store-safe Earn Diamonds APIs

Club Arena now calls the World Hub offerwall contracts for native store-safe mode, Diamonds terms, survey matching, and the existing Settings export/delete path.

## Why the gaps existed

1. **Native builds never read the feed.** `readPlayerTasks` returned an empty list whenever `IS_NATIVE_BUILD` was true, because the earlier store rule was "paid tasks on other sites stay on the web." That skipped `/api/offerwall/feed` entirely, so the native header, `storeSafe` answer, surveys and the Player Survey never reached the app.
2. **No native header.** Offerwall fetches sent only the bearer token. The server can also detect Capacitor Origin and UA, but the client never added `X-Smarter-Native-App: 1`.
3. **No Diamonds terms gate.** Partner offers launched without reading or writing `/api/offerwall/earn-consent`, so holds, reversals, no cash value and fraud enforcement were not accepted in this UI.
4. **Survey matching was not a separate choice.** Nothing posted `surveyMatchOptIn`, and a default-on or profile payload would have been possible if matching were folded into the Player Survey.
5. **`store_safe_blocked` was treated as a generic 403.** A hidden install offer refused by the server did not get its own words.

## What landed

- Native and web both read `/api/offerwall/feed` with no query. Native sends `X-Smarter-Native-App: 1` on every `/api/offerwall/*` fetch.
- Store-safe answers hide games, CPI and app-install offers. Surveys and first-party tasks stay. The Player Survey is still 1,000 Diamonds and still opens `/hub/player-survey`.
- Micro Tasks shows Diamonds terms (holds, clawbacks, no cash value, fraud), links `/diamonds-terms`, `/terms` and `/privacy`, and blocks a partner start until `POST { diamondsTerms: true }` succeeds.
- Survey matching is a separate checkbox, default off, `POST { surveyMatchOptIn }`. The client never sends profile attributes.
- Launch and start handle 403 `store_safe_blocked`.
- Settings already has Export Data and Close Account through `/api/auth/delete-account`. Micro Tasks links `/hub/settings` and does not add a second deletion path.

Pinned by `tests/micro-tasks-use-the-store-safe-apis.law.test.ts` and `tests/unit/earnDiamondsStoreSafe.test.ts`.
