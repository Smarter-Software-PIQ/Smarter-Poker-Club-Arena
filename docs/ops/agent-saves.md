# Agent Saves: Uncommitted Work Kept Off The External Drives

## Commit First

A commit in a linked worktree is already off the external drives: its objects and its branch live in `~/Documents/club-arena/.git`, on the internal disk. When SSD1 or SSD2 drops, committed work is still there and can be checked out somewhere else. Only uncommitted files are out of reach. `git commit` on your own branch, pushed or not, is the best save.

`scripts/ops/save-agent-work.sh` covers the rest. It writes uncommitted work into the same internal `.git` as `refs/agent-saves/<worktree id>`, without touching the worktree, its index, HEAD, its branch or the stash list.

## Why It Is Not Pushed

This repository is public. A save holds unreviewed work and untracked files. The credential scan knows the shape of a key; it does not know a player's name, a hand history or a pasted database reply. A ref outside `refs/heads` is still readable by anyone who asks GitHub for it, and stays readable after it is deleted for as long as GitHub keeps the object. So the script contacts no remote.

The other external drive was ruled out because both drop together. Writing work folders on the internal disk is against `MAC-STORAGE.md`; this writes only what a commit would write, to the place every commit already goes.

## Not Saved

Ignored files, `.env` files, files over 20 MB, nested repositories, and any file the repository's credential scan refuses. The log names each refused file and never prints a value.

## Restore

```bash
cd ~/Documents/club-arena || exit
bash scripts/ops/save-agent-work.sh --list
S=refs/agent-saves/<worktree id>
git log -1 "$S"                      # the commit it was based on, its branch and folder
git log --oneline "$S"               # earlier saves of the same worktree
git diff --stat <base> "$S"          # what it holds
```

Into a new worktree:

```bash
git worktree add --detach <new folder> <base>
git -C <new folder> restore --source="$S" --worktree -- .
```

One file, into a worktree you already have: `git restore --source="$S" --worktree -- <path>`.

A save is deleted 14 days after the last change to it.

## Save One Worktree Now

`bash scripts/ops/save-agent-work.sh --tree <worktree>`

## The Five-Minute Job: Read This Before Loading It

Finding out what changed costs one stat per tracked file. On December 30, 2026, with about 20 agents working, reading only the tracked files of three live worktrees of about 91,000 files took 8 seconds, and over 12 seconds twice (stopped there). A full `git status` with untracked files did not finish in 60 seconds. 28 worktrees had been used in the last half hour and 47 in the last two.

So one pass cannot cover them all. The script spends at most about 90 seconds per pass, longest unvisited worktree first, and gives up on a git call after 60 seconds. Every worktree is then reached about every half hour, not every five minutes, at the price of reading the external drives for about a third of the time. Whether that load helps to make the drives drop is not known.

`HARDENING.md` rules out new recurring jobs without an explicit instruction, and an earlier ten-minute snapshot job was retired on September 11, 2026 (#4189). Nothing loads this one. To load it:

```bash
cd ~/Documents/club-arena || exit
L=com.smarterpoker.save-agent-work
sed "s#__HOME__#$HOME#g" operations/ops-mac/launchd/$L.plist.template > ~/Library/LaunchAgents/$L.plist
plutil -lint ~/Library/LaunchAgents/$L.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/$L.plist
launchctl kickstart gui/$(id -u)/$L
tail ~/Library/Logs/save-agent-work.log
```

To remove it: `launchctl bootout gui/$(id -u)/com.smarterpoker.save-agent-work` and delete the plist.
