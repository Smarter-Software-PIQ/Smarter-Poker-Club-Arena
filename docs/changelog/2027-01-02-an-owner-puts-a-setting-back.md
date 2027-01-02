# An Owner Puts A Setting Back (2027-01-02)

**What happened.** The database has written down every save of a club's settings with the values it replaced since
August, and lets the owner read it. Nothing used it: an owner who saved a wrong name, rake or switch typed the old one
again from memory. A replaced or removed logo was worse. Club Settings deleted the old picture from storage in the
same breath, so it was lost.

**What changed.**

- After a save, the bar where Save stood says "Saved" with **Put Back**. Club Settings also has **Last Changes** near the
  top: the last three saves, what each setting was and is, and one key each. One tap, no question. It is itself a save,
  so it can be put back too.
- It covers what the page offers: name, description, tag line, club message, public, approval, rake, rake cap and logo.
  Each is offered only by the newest save that changed it and only while that save still stands, so nothing newer is
  undone unseen.
- A replaced or removed logo stays on file. A logo deleted before this change is refused in words, and nothing is saved.
- It uses the page's own row update, under the same rules. There is no new database function.

**How it cannot come back.** `tests/unit/putAClubSettingBack.test.tsx`, which also fails if the page deletes the logo it
replaces.
