# The Owner Reads Live Tournament Health

On December 30 the Nightly 35K was rebuilt in a loop for 40 minutes (`2026-12-30-nightly-35k-restart-loop.md`) and the owner heard about it from a player. Nothing he could open showed how many of one event's tables were dealing.

`fn_ca_tournament_live_health(p_window_seconds default 90)` is one read-only database function for that. For every RUNNING tournament the caller runs it returns the open tables, how many recorded a hand inside the window, players left, the level and when it began, the last recorded knockout, the busted players still waiting to be ranked (`fn_ca_absent_tournament_players`) and one verdict: frozen, slow, break, starting or healthy.

## The Verdict

- Frozen: no table has recorded a hand for the window (twice the window with fewer than four tables), or fewer than half the tables recorded one, or a busted player has waited three minutes to be ranked.
- Slow: fewer than four in five tables recorded a hand, or any busted player is waiting.
- Break: a scheduled break, an add-on break or a declared maintenance break.

Measured on `hand_history` for the incident: before it, 89 to 100 of 100 tables recorded a hand in any 90 seconds; from 20:50 to 21:25 Chicago, 0 to 42 of about 85 did. The rule reads frozen at seven of the eight five-minute marks in that span and slow at the other (42 of 83), before counting the 49 busted players who were waiting.

## Who Can Call It

A signed-in owner, co-owner or admin of the event's club, the owner of its union, or a platform admin. Everyone else gets no rows; a visitor is refused.

Law: `tests/the-owner-reads-live-tournament-health.law.test.ts`.
