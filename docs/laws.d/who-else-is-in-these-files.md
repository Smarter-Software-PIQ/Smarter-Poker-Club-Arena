# tests/who-else-is-in-these-files.law.test.ts

A push names every other lane's branch, pushed in the last day, that still differs from main in a file this branch changes (landed work, the lane's own branches and files everybody appends to are left out); a branch that cannot be read is "could not tell", never "nobody", and the answer never blocks a push.
