# Only Poker Near Me shows in the lobby ad, until further notice

Owner, January 1, 2027, 9:44 PM Central: "For until further notice, only have the Poker Near Me ad displayed."

- **Live list:** the other 13 `feature_*` rows in `ad_catalog` were set `is_active = false` the same evening. Nothing
  was deleted, and their approvals, views and taps are kept. Staff turn one back on in House Ads.
- **App:** without a live list (signed out, first visit, a failed read) the app used to rotate all fourteen built-in
  ads. It now shows Poker Near Me alone. A list saved on a device before this order is no longer read.

To bring the rotation back, turn the ads on in House Ads. No release is needed.
This covers the lobby, the session result and a knocked-out player's card, which share one component.
Pinned by `tests/the-lobby-ad-stays-as-dan-approved-it.law.test.tsx`.
