# A Lightning taper alert counts only Horses held over from before closing

Alert 463577 said PLO4 .50/1 Lightning "still has 6 players seated 140 min after taper ended". They had sat down
23 seconds before the check. The same thing happened to NLH .50/1 at 08:50 UTC.

Horses may start these two games at any hour (Dan, 2026-11-05), and most nights they do. The check counted every seat, so
it would have fired most nights. It now asks when each player's session began and counts only those from before the taper
ended. Horses who really are stranded are still reported, and the alert says how many.

Migration `20261224102329`. Law: `tests/a-lightning-taper-alert-counts-only-holdovers.law.test.ts`.
