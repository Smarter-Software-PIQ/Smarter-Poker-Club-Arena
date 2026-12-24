# Diamond Spins Contract 7: The Dashboard Says Where The Game Stands (2026-12-24)

Client only, and only on games won under contract 7.

- **An empty lit panel.** The middle face of the Donkey Cross and Crash dashboards held Book The Win. A sealed game has nothing to book, so the face was left blank. It now reads the street the donkey is on ("5 Of 12") and the climb ("1.38x").
- **Mines said the game was worth nothing.** Before a gem opened the board read "Total Profit (1.00x) 0.00 Chips", contract 6's arithmetic from the stake. A sealed game pays at least 1.5x, so it reads "Pays At Least (1.50x)", then "Prize (1.53x)" as gems open. A contract 6 board is unchanged.
- **The dashboard trailed the donkey.** Prize Chips moved only when the whole scene had settled, camera included, and on a slow device the next street began first. It now moves when the scene says the donkey has landed, with the scene's own caption.

Tests: `tests/e2e/css/diamond-spins-contract-7.spec.ts` (no lit face is empty, and the dashboard and the scene name the same street in one frame) and `tests/components/MinesGridPresentation.test.tsx`.
