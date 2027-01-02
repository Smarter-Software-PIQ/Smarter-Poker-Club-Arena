# A refused Horse decision says what was refused

Alerts 466781 and 466390. When the engine refuses a Horse's decision, the log
recorded a reason such as `policy_graph` and nothing about the decision, so
nobody could tell which rule to correct.

The refusal now names the answer and the policy steps that changed it, and
`horse_error_log` stores that under `context.refusal`, on normal and Lightning
tables. No card and no opponent record is stored. Play does not change.

This is a diagnostic. It does not fix the refusals.
