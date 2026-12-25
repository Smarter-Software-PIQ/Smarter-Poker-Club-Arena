# tests/a-gift-cap-check-keeps-reading-the-wide-journal.law.test.ts

Every migration after 20261214213812 that calls `fn_check_anti_farming_gift_cap` with a diamond journal amount casts it with `::integer` (the journal is `bigint`, the cap takes `integer`), any redefinition of `fn_enforce_anti_farming_caps()` keeps the cast and the out-of-range refusal, the trigger is never dropped without being recreated, and the fix keeps its live proof and probe, so diamond gifts cannot fail again with "function ... (uuid, uuid, bigint) does not exist".
