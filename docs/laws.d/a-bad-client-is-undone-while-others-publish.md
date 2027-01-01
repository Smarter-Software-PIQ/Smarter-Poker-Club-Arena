# tests/a-bad-client-is-undone-while-others-publish.law.test.ts

A client undo keeps its place in the production lock when another publication
arrives (`queue: max` on both callers), and goes back past the client players had
when it was asked, not merely past the one served when its turn came
(`undo_from`). A drill runs the real choice and the real origin script on a
throwaway origin behind a local web server, with a publication in between, and
times it. It never contacts production.
