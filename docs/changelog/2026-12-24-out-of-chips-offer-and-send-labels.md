# The out-of-chips popup leads with the deposit bonus, and every send says what it is (2026-12-24)

**Out of chips.** `DiamondBustPrompt` is still the one popup, still only on an observed bust, once
per dismissal, never in the Diamond Arena. When the club offers this player a live First Deposit
Bonus with a published number, it now leads with that bonus: the main plate opens the player's own
messages app with the text already written, and Diamond Spins is the second choice. Without a bonus
it is the Diamond Spins popup as before, plus a way to the chip request at the cashier.
The offer is read when the bust is seen and settled before the popup opens (2.5 seconds at most),
so nothing changes under a thumb.

`fn_diamond_games_entry` only reports a bust for a player holding 25 or more diamonds. The client
also accepts `out_of_chips` from the server, which reaches everybody else as soon as it is sent.

**Sends.** Under the amount, every place staff send chips prints one line: real chips to a player
count as a deposit, a promo wallet sends free chips, and your own Agent Wallet to your own Player
Wallet is your own transfer. Where neither line would be true (funding an agent, player to player)
nothing is printed.

**Pinned by** `tests/components/DiamondBustPrompt.test.tsx`, `tests/unit/useFirstDepositOffer.test.tsx`,
`tests/unit/sendKind.test.ts`, `tests/cashier-c2-wallet-modal.test.tsx` and
`tests/components/chip-transfer-modal-knows-both-ends.test.tsx`.
