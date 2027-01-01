# A closed test club no longer names pictures that are gone

The first look at the club pages as an iPhone (run 53173146237) found one fault:
Messenger asked for four club logos that do not exist. They belonged to clubs the
standalone certificate had opened and closed. It deleted each club's picture files
and left their addresses on the club, and a closed club is read-only, so they
stayed for good, one more with every run. No real club is affected.

The certificate now takes the pictures off the club, as its owner, while it is
still open, and only then deletes the files. If the club keeps them, the files stay.

Guard: `tests/unit/standaloneClubStaffAndScreens.test.ts`.
