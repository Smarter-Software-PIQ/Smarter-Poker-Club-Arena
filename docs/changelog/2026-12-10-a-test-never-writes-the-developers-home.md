# A Test Never Writes The Developer's Home Folder (2026-12-10)

## Why It Broke

The owner's Mac kept losing its SSH pins for the engine and Backup servers. `~/.ssh/known_hosts` was found holding one 27 byte line, `127.0.0.1 ssh-ed25519 AAAA`, on December 8 at 3:12 PM CST and on December 10 at 4:35 AM, 5:41 PM and 6:10 PM CST. Each time, `ssh ca-engine` refused the host key until someone pinned it again. The 6:37 PM cutover check on December 10 hit it minutes after the pins had been restored.

The line is a test fixture. Several law tests (for example `tests/wave-j-release-control-self-healing.law.test.ts`) run a Backup workflow step's own bash with `ssh` and `gh` replaced by stubs. Those steps start with `printf '%s\n' "$STANDBY_HOST_KEY" > ~/.ssh/known_hosts` and `printf '%s\n' "$SSH_KEY" > ~/.ssh/standby`. On a hosted runner that is a fresh home. On a developer's machine the child inherited the real HOME, so every pre-push overwrote the real file and left a 9 byte `~/.ssh/standby` holding `fake-key`.

## What Changed

`tests/setup.ts`, which vitest loads before every test file, now points HOME at a new temp directory (with an empty `.ssh` and a test-only git identity) and removes it when the process exits. Every child a test starts inherits it. The real value stays readable as `CLUB_ARENA_TEST_REAL_HOME`.

## Prevention

Law: `tests/a-test-never-writes-the-developers-home.law.test.ts` runs the exact lines the Backup steps run and proves the file lands in the throwaway HOME and not in the account's home.

## What A Player Or Room Will Notice

Nothing. This only changes where tests write their scratch files.
