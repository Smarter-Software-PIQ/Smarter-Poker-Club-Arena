# A prize from bought Diamonds is not a promo leak

Since December 30 a Diamond Spin paid mostly with bought Diamonds pays regular chips, with no play-through. The promo leak check was not told, so it reported each such prize as a critical leak, and one in the week would also have made the weekly accounting checks answer "not clear".

The check now follows the payment's receipt to the spin that started the game, and accepts the prize only when that spin is the player's own and is recorded as paying regular chips. Anything else is still reported.

Migration `20261231171047`. Evidence: `docs/production-alerts/evidence/bought-spin-prize-read-as-a-leak/`.
