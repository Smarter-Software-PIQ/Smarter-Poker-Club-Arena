# A proposed pull request describes itself, and one command restamps every pin

**New pull requests opened red.** The Agent Open PR automation opened a pushed
branch within seconds under one fixed line. A branch that touches a sensitive path
needs a "Security review:" section, so Ownership map refused it before its author
could write one: #14584, #14588, #14596 and #14599 in one morning.

The description is now the commit messages. Write `Security review:` in the commit
and the pull request opens with it. When a branch needs one and has none, the
automation gives its author four minutes to open the pull request first. The push
tool says the same.

**A change to `ci.yml` failed twice over its pins.** One line of it is recorded in a
projection, nine bindings and a manifest, and one binding pins three of the others.
The checker did not read the manifest; only a unit test did, twenty minutes into a
run. It now reads the `files` section of every hosted qualification manifest, and

```
python3 scripts/ci/restamp-source-bindings.py --key <name> --reason "<what differs, and what does not>"
```

restamps all of them in seconds and writes each one's audit block. It cannot judge a
change: read the diff first. It never touches an earlier record.
