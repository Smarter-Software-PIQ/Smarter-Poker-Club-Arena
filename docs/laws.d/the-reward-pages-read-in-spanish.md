# tests/the-reward-pages-read-in-spanish.law.test.tsx

Every sentence a player can read on the daily check-in, missions, collection and rewards center has Spanish in src/lib/rewardText/es.ts, and every catalog item has a Spanish name by id. English is the source and the fallback, so without this a new sentence would quietly stay English on a Spanish page. Staff-only text and the titles of World Hub training games (English there too) are listed as exceptions. A new reward screen opts in with `@jsxImportSource ../../lib/rewardText`.
