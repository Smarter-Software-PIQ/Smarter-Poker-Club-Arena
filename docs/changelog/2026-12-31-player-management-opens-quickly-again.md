# Player Management opens quickly again

Since the evening of December 30 the member list of a large club took about four seconds to load, because the database asked who may be listed several times for every member. It now asks once per member. The members shown, their figures and who may see them are unchanged.

Migration `20261231072250`. Evidence: `docs/production-alerts/evidence/roster-asks-the-listing-rule-row-by-row/`.
