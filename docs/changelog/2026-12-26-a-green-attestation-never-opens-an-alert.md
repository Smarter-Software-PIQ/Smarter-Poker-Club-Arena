# A green attestation never opens an alert (2026-12-26)

Alert 464015 was "Midway burn-in gate is GREEN", standing as a firing warning.
The recorder (`fn_try_record_owner_notification`) reads `data.green` to tell a
good result from a bad one; the gate sends `data.gate`. A green chip-integrity
result (463886) was closed but still said warning.

Both are now recorded resolved, severity info. A red gate and "attention
needed" still open.

The same function closed every older attestation of any kind whenever a new one
came, so a passed gate would have closed an open "Chip integrity: attention
needed". A new attestation now closes only older ones of its own measurement.

`scripts/ci/test-one-open-alert-row.py` shows both faults on the production
function before the migration and proves the rule after it; the law
`a-re-measured-condition-supersedes-its-earlier-alerts` holds the text.
