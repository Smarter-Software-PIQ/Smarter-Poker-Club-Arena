# A certification viewer still sees certification accounts

After each client release a reserved test account signs in and checks that an
agent cannot read private club data. It first finds itself on the club roster.

On December 30 the shared player listing rule began hiding test accounts from
every roster, including from the test account itself. The check stopped at that
line on every run, so the refusals after it were not verified.

Migration `20261231061603` lets a reserved certification account see reserved
certification accounts, as the roster rule of November 12 already did. A person
still never sees one.
