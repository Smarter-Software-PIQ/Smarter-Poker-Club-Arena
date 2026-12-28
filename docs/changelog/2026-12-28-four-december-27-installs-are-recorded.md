# Four installs of December 27 are recorded (2026-12-28)

Twelve migrations went into production on December 27 straight from work in progress, and no main
held a file for them (issue 14742). From 11:42 AM Chicago on December 28 each would have refused
every pull request here. World Hub #5034 records eight. These four are recorded here because World
Hub's checks read a file as if it were new. All are the bytes production stored, md5 compared.
None of the four is installed again.

One of them made an invite table whose link to the inviting player has no index. The file cannot
change, so a new migration builds that index, as was done for Home Games on December 17.
