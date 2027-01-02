# A Player Who Wins Far More From Borrowed Horses Than Play Explains Is Shown To The Owner

2027-01-02. Owner order: stop a colluding player from taking more from a club's borrowed Horses than its owner meant.

**What was missing.** The chips borrowed Horses lose are one club owner's own. The platform's scans look at pairs of players, and since December 22 they rightly skip every pair with a Horse in it: beating a Horse is poker. So nothing would have shown an owner that one player was taking his bank's chips steadily.

**What it does.** The daily collusion scan, which already runs, also looks at each club that borrowed Horses in the last seven days. Hand by hand, it adds up what each player won from them. It raises one flag when that is more than a strong winner (20 big blinds per 100 hands) plus three times the player's own swings, over at least 50 hands and 300 big blinds. The owner sees it on the Anti-Cheat Dashboard he already has; staff see it in their queue.

**How the line was chosen.** The same sum was read for every cash player on the platform over four days: 2,227 player-days of 30 hands or more. The highest anybody reached was 2.32, and 117 of those days were wins of 500 big blinds or more. An ordinary winner, a big one included, is not flagged.

**Nothing follows from a flag.** Its type holds no prize, no reward and no chip, and its words say it may be a good run. There is one at a time, and a decided one does not return with the same hands. The owner winning from his own bank is left out, and so is the certificate's club. It asks who was borrowed, never who is a Horse.

**Found on the way.** A co-owner or an admin could dismiss a flag about himself. The review door now refuses that.

**What bounds the loss itself** is the seven-day limit (`2027-01-02-one-switch-stops-borrowed-horses.md`). This only makes somebody look.

**What keeps it.** `tests/unit/anUnusualWinnerIsShownToTheOwner.pg.test.ts` installs the migration over the scan and the review door exactly as production holds them (the fingerprints are production's own) and plays out a steady taker, four kinds of ordinary winner, and every chip that must not be counted.
