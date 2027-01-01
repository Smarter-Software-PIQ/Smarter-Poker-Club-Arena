# 2026-12-31 - the jackpot page is measured after its redirect

The old club jackpot page sends the player to the lobby with the jackpot window
open. The post-deploy width check sometimes read the address before that
redirect and then failed because the page "navigated while resizing"
(run 52982714675). It now waits for the lobby address, as it already does for
the old cashier and invite doors. No player-facing change.
