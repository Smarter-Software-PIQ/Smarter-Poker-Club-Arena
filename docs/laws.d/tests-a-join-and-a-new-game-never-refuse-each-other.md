# tests/a-join-and-a-new-game-never-refuse-each-other.law.test.ts

A union join takes the club's settlement lane, then its row, then its game key, and a new game takes the row and then the key. The join once took the key first, so a join and a new Spin at the same moment refused each other. Both are played at once on a real PostgreSQL, before and after. Writing a membership that already exists takes no lane.
