# The Certificate Removes A Player And Has Him Back (2027-01-02)

An owner can bring back a player he removed (`fn_bring_back_club_member`). Nothing proved it on production, because a
player is removed only with an empty wallet and every player of the certificate holds chips.

The roles part now takes one player's chips into the bank, removes him, brings him back, checks that his role, agent,
status, nickname and joining date are what they were, and gives the chips back. Six calls, no game and no wait, so the
time limit is not touched. A run that dies in between leaves him removed, and `putRolesBack` brings him back before the
next run. Tests: `tests/unit/standaloneClubStaffAndScreens.test.ts`.
