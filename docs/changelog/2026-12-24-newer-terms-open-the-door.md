# Newer terms open the door

On December 24 the Terms changed (#14220), the database accepted them from 8:17 AM Central, and the
client was rolled back to the December 23 terms (#14242). A player who accepted in between holds the
newer revision. The client matched only its own exact revision, so it would have asked them again,
and the database refuses to put an older acceptance over a newer one: they could never get in.

An acceptance now counts when it is the revision the client shows or one dated later
(`coversPublishedTerms`). Older terms, different words on the same day and unreadable values are still
asked again. No database change. Pinned in `tests/a-terms-change-never-locks-players-out.law.test.ts`.
