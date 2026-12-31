# Moving or renaming a tournament onto another one works

Since December 30 a new tournament that shares its name and start time with
another in the club is numbered " #2". Moving or renaming one onto the same name
and time was still refused: the owner's edit failed, and a daily schedule whose
start time was changed could not carry its event along.

Migration `20261231042211` applies the same numbering to a moved or renamed
event. An event never collides with itself, and a name that already ends in a
number takes the next one. A schedule still cannot put one occurrence on the
board twice.
