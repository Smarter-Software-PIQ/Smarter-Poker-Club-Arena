# tests/a-red-main-is-paged.law.test.ts

A push to main runs the laws it can have broken on main itself, from the last main found good, and a law that fails there twice and not on that last good main fires MainIsRed in the production alerts once and resolves it when main passes; a failed scheduled ci.yml run on main does the same; the job that runs the laws holds no secret, and an answer that cannot be read never resolves anything.
