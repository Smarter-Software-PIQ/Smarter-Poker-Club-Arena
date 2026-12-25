# Players Are Locked Out: Put The Last Good Client Back

Use this when players cannot get in or play and the cause is the client they were just given: `PlayerCheckFailing`, `PlayersLockedOutByTerms`, `LiveSignInCheckFailing`, or players saying so. If the engine or the database is at fault, going back to an older client does not help; start at [engine-down.md](engine-down.md) or [tables-say-reconnecting.md](tables-say-reconnecting.md).

## Club Arena: one command

From any checkout of current main, signed in to `gh`:

```bash
bash scripts/release/undo-client.sh --by "<your name or session>" --reason "<what players are hitting>"
```

It asks the one publisher (`publish-club-arena.yml`, component `client-undo`) to serve again a release the origin still holds. That run:

1. reads which client is served and which older ones the origin holds;
2. picks the newest older one the live database accepts: its own terms revision, and that no function or table its files call was taken away since it was built. One that is refused is passed over and named in the log; if none is accepted, nothing changes;
3. records who and why as the critical alert `ClubArenaClientUndone`. From this moment every other publication is held;
4. proves the release byte for byte, and that every file it asks for is still served, then moves the origin's one pointer;
5. checks both public addresses.

Players get the older client on their next load, and open tabs keep working: the origin never removes files a tab may ask for. `--to <full sha>` names a release instead of taking the newest good one. `--rehearse` does all of it except the change and the hold.

If another publication is mid-transaction, the undo waits for it; that is the publisher's own lock.

## Then: fix it and publish again

Publishing stays held, or the next merge would hand players the bad client again. The fixing pull request adds an entry to `ops/live-check-fixes.json`:

```json
{
  "lane": "client-undo",
  "id": "terms-revision-1225",
  "fixes": "The client asked for terms the database did not have; it now asks for the installed revision."
}
```

Its publication is admitted and closes the alert. If the client was never at fault (for example, the database was repaired), close `ClubArenaClientUndone` in Production Alerts as fixed, then publish current main by sending `publish-club-arena` with the exact main SHA ([PUBLISHING.md](../../PUBLISHING.md)).

## What it does not cover

- It checks that no database function it calls was taken away since, not that its arguments are unchanged.
- The origin keeps the last 10 releases. A bad client that was followed by ten more publications may have no good one behind it; the run then says so and changes nothing.
- The installed app takes its bundle from the store or Capgo, not from this origin.

## World Hub (sign-in pages, `/api/*`)

Vercel keeps earlier deployments. The check and the steps are in the World Hub repository: `docs/runbooks/undo-world-hub.md`.

## Rehearsal

```bash
bash scripts/release/undo-client.sh --by "<who>" --reason "Rehearsal of the client undo" --rehearse
```

Players are not changed. The result is an `info` row from `club-arena.client-undo` in Production Alerts.
