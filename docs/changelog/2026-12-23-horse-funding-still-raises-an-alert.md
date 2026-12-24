# Horse funding still raises an alert

On December 23 a hand-run batch moved 2,355,159.70 chips from two club banks to 660 horses, and the money tripwire
froze every chip and seat for 43 minutes. `20261223203638` fixed the freeze by leaving `horse_funding` out of
`platform_outflow` altogether, which also ended the alert: any amount under that label went unreported.

`20261223231017` counts it for the alert again. The freeze still leaves it out, but only from a club bank to a player
wallet. The tripwire's PostgreSQL proof now runs in CI, in its own workflow; it never had.
