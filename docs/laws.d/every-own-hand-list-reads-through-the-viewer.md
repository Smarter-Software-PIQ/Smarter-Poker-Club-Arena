# tests/every-own-hand-list-reads-through-the-viewer.law.test.ts

Every `ca_own_hand_history*` function that reads `hand_history` returns its rows through `fn_ca_hand_for_viewer`, which replaces the other seats' account ids at an anonymous table. The rule covers the whole family, so a new sibling cannot be missed the way the game-mode one was.
