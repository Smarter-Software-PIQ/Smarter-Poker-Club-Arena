Issue #14951 identified missing Commander phase 5 and 6 production SQL. Both files match the installed bytes. All 11 tables have row security and all 27 named indexes are valid. These files only record history.
A separate migration sets the vacuum and analyze thresholds for device heartbeats and verifies both values. It leaves the installed files unchanged.
