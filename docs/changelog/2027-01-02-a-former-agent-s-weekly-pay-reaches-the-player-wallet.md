# A former agent's weekly pay reaches the player wallet

**What was wrong.** The weekly payout credits a week's commission to the agent wallet, also when the person became a
player before the payout. It has to: until the last round is done, that wallet may still pay the players who were under
them. Nothing moved the rest afterwards, and a player has no agent wallet on any screen. On January 2, 2027, 65 people
held 46,179.32 chips that way, all of it credited after they had become players (payouts of October 27 and 28 and
November 2, 2026). `chip_ledger` explains every one of the 65 balances to the cent.

**What changed.** The step that finishes a payout run (`weekly_payout_finalize`) now moves what is left in the agent
wallet of every payee who is a player to their own player wallet in the same club, in the same transaction, once per
run. Chips reserved for another week stay. An agent's wallet is untouched. The notice says "your wallet".

**One person's move never stops the payout.** It is the last step of everybody's Monday. Each move runs in its own
subtransaction, with the ledger's commit-time checks asked inside it. One that fails is undone alone: those chips stay in
the agent wallet, everybody else is paid, the run finishes, and one finding names each such person, the chips and the
reason (`weekly-close:former_agent_wallet`, through `fn_ca_raise_drift_incident`). Nothing tries again by itself. The
finding carries no club of its own, because that door files nothing about a club outside its own list, which would have
kept a standalone club's finding from everybody.

The only other door that could credit a former agent's wallet is fixed at its line: a ticket issued from the agent wallet
and cancelled after the role change is refunded to the player wallet.

**Not covered.** The one-time adjustment door of October 2026 (`fn_ca_settle_approved_agent_adjustment`) still pays the
agent wallet; only a reviewed migration can call it. A ticket paid from a promo wallet still returns there, because promo
chips may not become ordinary chips.

**The 65 balances** are settled by their own migration, after this one.

**Proof.** `scripts/ci/test-rakeback-cascade-real-runner-postgres.py` runs a whole week through production's own runner
with an agent made a player between the week and its payout. On the old bodies the chips stay behind and the notice names
a wallet the person does not have; with the migration the exact rest arrives with one ledger leg and no chip made or lost.
