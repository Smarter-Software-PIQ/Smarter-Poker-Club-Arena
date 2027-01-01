# tests/spin-metrics-open-boards-exclude-private-matches.law.test.ts

`public.fn_spin_metrics(integer)` excludes open `public.private_seat_first_matches` (`status <> 'closed'`) alongside parked floors from `open_boards`, so a private friend-invite Spin waiting for its creator's friends never triggers a false `SpinFleetProducingNothing` alert.
