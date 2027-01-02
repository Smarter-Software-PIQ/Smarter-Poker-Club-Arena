# The Staff Headline Counts Real Open Clubs (2027-01-02)

World Hub's staff console counted every row: 219 clubs on January 2, where 8 real ones were open. The rest are closed
clubs and clubs the release checks make. `fn_sp_headline_counts` answers for it now: the open clubs of real owners, the
memberships in force in them and their open tables. Whose club counts is `smarter_private.sp_counted_club_ids`, the
rule the owner's daily email uses; there is no second copy. Proof: `tests/unit/theStaffHeadlineCountsRealClubs.pg.test.ts`.
