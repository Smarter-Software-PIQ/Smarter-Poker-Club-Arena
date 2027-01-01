# A New Rule Never Gives A Standalone Club Less

**What was wrong.** Three limits on standalone clubs reached production, and nothing would have stopped a fourth. Each was built and watched through the Midway Union.

**Fix.** Every pull request now runs `scripts/ci/standalone-parity.mjs`. It refuses a new rule that asks whether a club is in a union, names Midway or one of its clubs, or gives a tool to union screens alone. Every such rule already in the app was read and is listed in `docs/standalone-parity.d` with why it is there and what a standalone club gets instead.

**What reading them found.** A recurring tournament's guarantee was cut in half: see `2026-12-31-an-owner-s-guarantee-is-the-figure-he-typed.md`. Three unpaid leaderboard boards added for Midway on December 30 (tournament points, new players, weekly play) have no club version yet; they are marked OPEN GAP in `docs/standalone-parity.d/surfaces.json`.

**Cannot come back.** `a-standalone-club-does-whatever-a-union-club-does.law.test.ts` puts each of the three original gaps back and requires a refusal.
