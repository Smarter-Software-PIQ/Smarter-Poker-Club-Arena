# tests/a-hung-checkout-never-holds-publishing.law.test.ts

2026-12-25, 8:41 PM Chicago: the checkout of the last publishing job stopped moving while the job held the production lock. It had no limit of its own, so it held every publication for the job's whole 25 minutes. The law pins that every checkout in the three publisher files has a limit of at most five minutes, and that each one between a merge and players (and in the job that puts players back on the last good client) gets exactly one fresh try: the same checkout, only when the first did not finish, whose own failure stops the job.
