# club-create-certificate-names-its-error (2026-12-23)

The new reader against the real logs of the runs behind the alerts:

| alert  | run         | reported on arrival                           | new reader                                                                      |
| ------ | ----------- | --------------------------------------------- | ------------------------------------------------------------------------------- |
| 457086 | 49631576362 | `* [new branch] ...a-refused-chair`           | `[production-e2e-account] FAILED: fetch failed`                                 |
| 457134 | 49668845526 | `* [new branch] ...a-refused-chair`           | `[production-e2e-account] FAILED: canceling statement due to statement timeout` |
| 458032 | 50203032708 | `* [new branch] ...manual-ddl-refused`        | `Club Create Capacity Refused: 100,000 Chips Available; 300,000 Required; ...`  |
| 460630 | 50659723167 | `Error: expect(locator).toBeVisible() failed` | the same                                                                        |

Create Club during a break, from the Supabase gateway log, 2026-12-22 05:30 to 2026-12-23 05:20 UTC: 3 answers of 500, at
16:02:23, 22:01:22 and 01:02:41. Each is inside a scheduled cutover break. The Postgres log has the refusal for the last one,
`55006 PLATFORM_FROZEN` from `fn_record_new_club_opening_bank`, at 01:02:41.
