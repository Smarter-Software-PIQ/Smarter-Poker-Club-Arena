# A Legacy Horse Option Brings Its Cost Law By Amendment

2026-12-27. PLO Strategy lane. A Horse option registered before 2026-12-10 that was held off-only never had to prove its decision cost.
The day its hold is lifted it must, and there was no declared place to name that law: the old list is frozen and an amendment file was
refused one.

An amendment file (`server/src/engine/horseOptions/declared/<option>.<slug>.json`) may now carry `costLaw`, only to add a cost law to an
existing option that has none. The engine refuses to load one for an option that already has a cost law or an exemption, and two for the
same option. An amendment still never carries a switch, scope, class, basis, stage or acted receipts.

Nothing changes in play: no option, no decision and no switch is touched. Why:
`docs/horse-root-causes.d/a-legacy-option-leaving-off-only-had-no-place-for-its-cost-law.md`.
