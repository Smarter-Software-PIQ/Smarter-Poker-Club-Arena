# tests/promo-uncalled-bet-does-not-leak-cashable-chips.law.test.ts

Promo cash-hand functions never double-subtract returned_uncalled from contributions and guard zero-contribution wins against leaking locked promo profit into cashable chips.
