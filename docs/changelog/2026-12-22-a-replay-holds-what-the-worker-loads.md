# 2026-12-22: A Horse Replay Holds What The Decision Worker Loads

Measurement tooling only. No Horse decision changes, no option, no migration.

- Replays of recorded Horse decisions now hold the solver open-node store, the stored lifetime profiles of Horse opponents, the plan a Horse carries between streets and the live phase modes. Without them, decisions with nothing to call after the flop did not match what live Horses did.
- No Limit flop and turn openings now reproduce (excess +0.9% and +1.1%, from +4.9% and +4.8%); the river fell from +10.1% to +3.4%. PLO turn fell from +4.8% to +3.7% and river from +4.1% to +2.4%.
- Both replay entry points refuse a memory-on Hold'em job without the store, and the option guard pulls it and does not judge a replay that ran without it.
- Record: `docs/horse-root-causes.d/the-replay-had-no-solver-store-plan-or-horse-profile.md`.
