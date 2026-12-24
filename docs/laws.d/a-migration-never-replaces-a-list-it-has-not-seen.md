# tests/a-migration-never-replaces-a-list-it-has-not-seen.law.test.ts

A migration that redefines a function is held at the merge window while main holds a migration that redefined the same function and the branch does not (no outage override opens it), a push that brings a migration renews the pull requests that wait for no window, and a function that is only a list never loses a name unless the file dropping it says so.
