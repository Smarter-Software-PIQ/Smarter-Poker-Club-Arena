# The publisher asks the live database about the terms before it switches the client

On December 23 and 24 the client went live with a terms revision whose migration
was merged but not installed, so nobody could accept the terms. The existing law
compares the client with migration files, and a merged file passes it.

`scripts/ci/check-terms-revision-publication.mjs` now runs in the publisher
before the origin is touched. It calls the live `fn_ca_accept_terms_revision` in
a read-only transaction. If the revision is refused, or the answer cannot be
read, the published client stays as it is and one Production Alerts row opens.
The next admitted publication resolves that row.

While main sends a refused revision, no other client change publishes either.
Install the terms migration before merging the client that sends the revision.

It asks the database only. The World Hub accept route kept its own list of
revisions when this was written; World Hub #4696 removes that list.
