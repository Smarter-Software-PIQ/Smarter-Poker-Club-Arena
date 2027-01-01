# tests/who-else-is-in-these-files.law.test.ts

A push names every other lane's branch, pushed in the last day, that still differs from main in a file this branch changes (landed work, the lane's own branches and files everybody appends to are left out); a branch that cannot be read is "could not tell", never "nobody", and the answer stops only the first push of a branch that changes the same lines as one already up, until a commit line `Coordinated-with: <branch>` names it. Every branch is read whatever its name begins with, except copies, and the same edit made twice counts.
