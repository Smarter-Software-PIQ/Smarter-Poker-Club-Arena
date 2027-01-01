# A closed test club no longer names pictures that are gone

The first look at the club pages as an iPhone (run 53173146237) found one fault:
Messenger asked for four club logos that do not exist. They belonged to clubs the
standalone certificate had opened and closed. It deleted each club's picture files
and left their addresses on the club, and a closed club is read-only, so they
stayed for good, one more with every run. No real club is affected.

The certificate now takes the pictures off the club, as its owner, while it is
still open, and only then deletes the files. If the club keeps them, the files stay.

**Why Messenger asked.** The header menu lists the pages a person can act as, and
that list kept every club the person had ever been in, closed ones included. It
draws each page's own copy of the club's picture, even while the menu is shut. The
list is corrected in the World Hub; the dead copies are cleared here. One of them
was a real club's: Club Savage's page still named a crest retired in December.

**Why Chromium said nothing.** It saw the same four. Supabase answers for a missing
file with an error in JSON, and Chromium blocks such an answer to a picture without
reporting a response. The page check now counts that as the failed request it is.

**A missing club picture shows the club's own mark** in the Cashier, club details,
invitation and search pages too, through one component, `ClubLogoImage`.

Guards: `tests/unit/standaloneClubStaffAndScreens.test.ts`,
`tests/unit/standaloneClubPages.test.ts`,
`tests/unit/aMissingClubPictureShowsItsMark.test.tsx`.
