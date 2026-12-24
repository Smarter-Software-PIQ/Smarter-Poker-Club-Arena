# A migration already installed under another version leaves the queue (2026-12-24)

`20261224105002` makes the database accept the December 24 terms. It merged, but never installed, because files ahead of it in the queue were refused. At 8:17 AM Chicago the same function was installed directly as `20261224141724`; the two bodies are identical (md5 e890472ff9fa4b407674fd5f231265e8).

The installer sends whatever is in `supabase/migrations` and not installed, oldest first. When it reached `20261224105002` it would have been refused, because the file names the function text that was live before 8:17, and every newer migration would have waited behind it. So the file moves, unchanged, to `supabase/retired-unapplied`.

Nothing is installed or changed by this. The change production is running is recorded under its own version, and this file sealed as its superseded twin, in #14259.
