# tests/micro-tasks-tell-the-truth.law.test.ts

Micro Tasks show stars, times, credit waits and pictures only when a player, a partner or the feed supplied them. Nothing on the page is computed from an offer id or a category, a payment is read from the feed because neither payment table is published to Realtime, the client never keeps its own rejection registry or keyword filter, and every start and launch sends the first-party device id and never ignores a fraud 403.
