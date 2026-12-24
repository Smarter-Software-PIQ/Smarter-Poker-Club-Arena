# Hands listed by game mode keep an anonymous table anonymous

`ca_own_hand_history_separated_by_club` returned stored rows, so a hand from an anonymous table carried the other seats' real account ids. Its sibling has hidden them since 2026-12-08. Migration `20261224034941` reads this list the same way. None of the last 5,000 hands came from an anonymous table. Law: `tests/every-own-hand-list-reads-through-the-viewer.law.test.ts`.
