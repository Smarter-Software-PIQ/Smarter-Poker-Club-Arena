# Staged Creation Seals A Flight Plan

**What this adds.** `20261217180843`: `fn_create_staged_tournament_request` (production
`bd4765c8...`) sends a plan whose first stage is a flight to `fn_operator_seal_flight_plan`
and every other plan to `fn_operator_seal_stage_plan` as before; its withdrawal replay
accepts either sealed kind. Before, a flight plan reached the single-flight seal, which
refuses its `kind` key, so no flight event could be created through the one atomic door.

**Hardening.** `tests/a-staged-create-seals-a-flight-plan-or-creates-nothing.law.test.ts`;
the harness creates a 3-flight event in one request as a signed-in operator, replays it,
proves a refused flight plan leaves no tournament, and that a single-flight plan still
reaches the single-flight seal.
