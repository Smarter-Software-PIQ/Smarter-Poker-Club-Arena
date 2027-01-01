# A tournament refused by the maintenance break says so

Alert 466769. Between 21:59Z and 22:04Z on December 31 a club operator tried four times to create a tournament. The maintenance break refused each one correctly, but the form said "Could Not Create The Tournament Because Something It Depends On Changed. Refresh And Try Again." The fifth try, after the break, worked.

`fn_ca_normalize_new_mtt_capacity` raises `MTT_CREATION_PLATFORM_FROZEN` under SQLSTATE 55000. `tournamentCreateDbErrorMessage` read only the SQLSTATE, and its 55000 branch has that sentence for everything except a guarantee.

The break is now recognised before the SQLSTATE is read. The Create Game form and the table setup page both name the wait, the way the tournament entry doors have since December 23.

Law: `tests/a-frozen-creation-says-when-it-opens.law.test.tsx`.
