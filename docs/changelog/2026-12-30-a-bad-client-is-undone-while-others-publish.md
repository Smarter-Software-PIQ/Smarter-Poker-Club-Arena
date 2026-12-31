# 2026-12-30: A bad client is undone while others publish

Lane: ci-and-agent-tooling. Incident: an-undo-meets-another-publication.

## What Was Slow Or Wrong

The client undo of December 25 was rehearsed on production once, on a quiet origin, and works: 2 minutes 9 seconds from the command to the end. Reading it against today's rate of publishing found two faults. Neither has happened yet; both need another publication going out while players are locked out, which is now the usual case.

1. A waiting undo could be thrown away. It waits for the production lock, and GitHub kept one waiting job there: the next publication to arrive would replace it.
2. An undo that waited could put back the bad client. It chose "the newest release older than the one served" after its wait. If another publication had gone out by then, that release was the very client players were locked out of.

It also downloaded the whole repository to read four things, 29 of its 55 seconds.

## Why It Broke

The undo was designed and proved with nothing else publishing. Its request named what to go back to but never what it was about, and the lock's default of one waiting job suits publications, where the newest carries the rest, but not an undo, which nothing newer carries.

## What Changed

- Both callers of the production lock keep every waiting job (`queue: max`). Pushes have two lanes, so at most two of them are ever there.
- `scripts/ops/undo-client.sh` records the client players have when it is run (`undo_from`), and the choice goes back past that one and anything published since. If players already have an older client, the undo refuses instead of going back twice. A request without it behaves as before.
- The undo checks out only what it reads.
- `docs/ops/undo-a-client-release.md`: one screen, the command and the expected time.

## What Stops It Coming Back

`tests/a-bad-client-is-undone-while-others-publish.law.test.ts` pins the lock and the choice, and drills the real choice and the real origin script on a throwaway origin of 2,500 files a release behind a local web server, with a publication in between. It asks the web server what players get, and fails if that is not the good client within a minute. It never contacts production.
