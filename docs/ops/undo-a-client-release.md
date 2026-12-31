# Undo A Client Release

Use this when the Club Arena client players were just given is the fault. It does not help when the engine or the database is.

```bash
bash scripts/ops/undo-client.sh --by "<who>" --reason "<what players are hitting>"
```

Run it from a checkout of current main, signed in to `gh`. It follows its own run and prints what players have at the end.

| Option            | What it does                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| (none)            | Goes back to the newest client older than the one players have, if the live database accepts it |
| `--to <full sha>` | Goes back to that client instead                                                                |
| `--rehearse`      | Does everything except the change                                                               |

**Expected time: about two minutes.** The production rehearsal of December 26 took 2 min 9 s from the command to the end. If a publication is already going out, the undo waits for it to finish, usually one to two minutes more, and keeps its place.

**What it changes.** One pointer on the origin. Players get the older client on their next load. Every other publication is held from then on.

**Then.** Fix the fault and add an entry to `ops/live-check-fixes.json` in the same pull request, lane `client-undo`. That publication is let through and ends the hold.

**When it refuses,** nothing has changed and its log says why. The usual reason is that none of the last 10 releases, which is all the origin keeps, is older and still accepted by the database. With many publications a day that is a few hours, so undo early.

The whole procedure, and the World Hub's own: [players-locked-out.md](../runbooks/players-locked-out.md).

**Practice.** Once in each Chicago month the hourly production integrity audit runs the drill on a throwaway origin, in a job that has no secret and no network, so it cannot touch the live site. The issue labelled `undo-practice` holds the last pass; it is open only when a drill failed or 35 days went by without a pass.
