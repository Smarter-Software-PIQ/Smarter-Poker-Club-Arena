# Who Else Is In These Files

Two chats built the same tournament fix on December 25. A branch claim would have caught it only if both had typed the
same feature name, and nothing makes a session claim at all.

`node scripts/agents/who-else.mjs <file> [...]` names every other lane's branch, pushed in the last day, with unlanded
changes to those files. The pre-push hook asks it for the files being pushed. It advises and never blocks. Claims stay as
they are.
