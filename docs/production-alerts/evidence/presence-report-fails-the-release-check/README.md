# presence-report-fails-the-release-check

Rows 466773 and 371597. Post-Deploy E2E run 53038209608, commit `285c56c02`, job 164238129455, failed in two places.

1. `financial-admin-deep.spec.ts:456`: "Financial read-only guard blocked 5 REST mutations", all `POST /rest/v1/rpc/fn_report_presence_location`. It failed again on the re-check. `285c56c02` (#15509) is the commit that added the call. It is made on every page.
2. `gameplay-customization-runtime.spec.ts:1404`: "deadlock detected". A different cause; not fixed here.
