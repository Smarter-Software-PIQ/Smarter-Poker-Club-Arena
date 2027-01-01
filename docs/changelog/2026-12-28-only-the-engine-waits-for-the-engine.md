# Only the engine waits for the engine

**What happened.** On December 28 an agent held the welcome-chips fix (#14916) for "the next
installation window, 1:10 PM". Nothing in it touches the poker engine. The owner has said since
December 22 that such changes never wait.

**Why.** Not the instructions: the required check "Migration merge window" said so. Its list of what
the engine uses is read from the code, and it also added every function a trigger runs on any table of
play, on `club_members` and on the chip ledger. That was 269 of 1,042 names, none of which the engine
calls: the signup bonus, the "you cashed" message, agent counts, promo rules. Installing one changes it
for everyone at once, whichever engine is serving, so an engine window protects nothing.

**Fix.** Only the triggers of a hand or a seat count. The held text now names the engine object and says
that everything else publishes now, instead of "Migrations merge 10-27 min after a cycle". AGENTS.md,
AGENT-PLAYBOOK.md, PUBLISHING.md and CLAUDE.md carry one paragraph with what waits and what never does.

**So it stays fixed.** The law test holds both real changes as cases that must not wait, a hand-save
trigger as one that must, and JavaScript and Python to one answer on every migration.
