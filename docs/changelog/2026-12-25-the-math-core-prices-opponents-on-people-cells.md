# The Omaha Math Core Prices Opponents On People Cells (2026-12-25)

The default-off Omaha math core (`omahaMathCore` and its street flags) no longer reads a table that pools people and
Horses in one cell. Its three pooled tables are loaded by no module (kept on disk: their registry is sealed by path). `omahaMathCore/peopleTables.v1.json` holds what people do at
the same keys (measured cells only: 40 or more opportunities, 8 or more people, nobody over a third; PLO4 and PLO5
apart), fitted by `server/scripts/omaha-math-core-people-fit.ts` on hands with a person seated, 2026-11-01 to 12-11.
Where no people cell is measured the core prices on the equilibrium reference. The Horses' play at the same keys is a
record outside the engine. Law: `aMathCorePricesOpponentsOnPeopleCells.law.test.ts`. Root cause:
`docs/horse-root-causes.d/the-math-core-priced-people-on-pooled-cells-that-were-horse-play.md`.

No live decision changes: every option of the package is off.
