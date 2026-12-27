# A list search never says missing when the machine is busy

`tests/dr-posture.test.ts` failed once on an unrelated pull request (#14618): the Backup restore went to create the
database role `authenticated`, which was in the list of existing roles.

Why: `standby-engine.sh` asked "is this name in the list" as `printf list | grep -q name`. `grep -q` stops reading at the
first match. If the writer has not finished, it dies of SIGPIPE, and `set -o pipefail` turns the whole line into a
failure, so a name that was found reads as missing. It only happens when the machine is busy.

Twelve places asked that way. The answers decide whether a role is created again (which fails the Backup refresh),
whether a restarted Backup engine is noticed during a restore, whether it is stopped first, and whether an image or
container is in use before cleanup removes it.

Fix: `has_line` compares inside bash. There is no pipe and nothing to end early. Pinned in `tests/dr-posture.test.ts` with
a list longer than a pipe holds, and the old form is refused in that script.

Found on the way: the Backup rehearsal's player witness (`player-reconnect.mjs`) failed on Node 24. The predecessor's
connection is dropped on purpose once the seat is seen, and Node 24 reports that drop as an error just before the close.
The witness now lets the close answer, and only for the predecessor after its seat was seen.
