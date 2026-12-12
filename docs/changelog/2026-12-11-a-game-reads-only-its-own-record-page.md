# A game's lifetime chain reads only its own record page (2026-12-11)

- New `fn_horse_own_record_family_page` (migration `20261211234146`, index on `(family, accepted_at, hand_key)`): the keyset page of `horse_own_record_hands` for one game. `readOwnRecordPage(..., family)` uses it, and falls back to the shared page until it is installed.
- The `omahaBetReadIsLifetime` loader (option OFF, Evidence NOT MET) names its game, so each chain's load time grows with its own game's lifetime only. On the start-up model at three times the Dec 11 volume: PLO5 12.5 s and PLO4 5.6 s, against 27.6 s with the shared page (limit 15 s).
- The recency weighting for a weighted lifetime record was fit on the hands before Nov 20: no finite half-life beats none (record19/FIT.md), so no weighted variant was built.
