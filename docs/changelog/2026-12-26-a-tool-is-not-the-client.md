# A Horse script no longer republishes the client

**Measured over the last 150 merges.** 46 changed the client. 104 did not, and 64
of those still rebuilt it, ran sixteen test machines, replaced the live copy with
an identical one and started the browser certificate behind it. When several land
together, a real client change waits behind them.

**Why.** `client-runtime-inputs.mjs` decides whether players keep the client they
have. It counted every file under `scripts/` as part of the client unless it was
named one by one, and the list had not followed the Horse, release and monitoring
tools added since. It also read any JSON whose name contains the letters "lock"
as a lock file: `promo-unlock-steps`, `HorseRiverNoBlockerBet`.

**Change.** Six tool folders, 28 exact CI tools, CI's python and the engine's own
emit and runtime projects are named as not the client; a lock file is one whose
name ends in "lock". Of the same 150 merges, 13 would now republish without a
client change, nearly all of them changes to the publisher or its certificate,
which should run it.

**What keeps it safe.** What the real build reads still overrides the list.
`tests/a-tool-is-not-the-client.law.test.ts` works out from `package.json`, Vite
and the publish workflows what they run and import, and fails if a named tool is
among them. It refused this change's own first draft, which had included a shell
script the publisher starts. An unknown file elsewhere under `scripts/` still
publishes. `client-runtime-retention.test.mjs` used to pin an unknown
`scripts/ops/` file as a client file; that line moved to `scripts/`.
