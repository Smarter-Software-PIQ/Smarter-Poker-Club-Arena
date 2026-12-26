# Publish checkouts start from kept packs

The client build and each of its sixteen test runners checked out the whole
repository from an empty folder on every merge: 850 MB and 90,927 files, 55
seconds, on the critical path (66 publications of December 24 and 25 measured).

Nothing in that checkout can be dropped. The client tests read the repository's
history and its evidence files, and the build stamp needs complete ancestry. So
the checkout stays complete, and stops starting from nothing: once a week the
`publication-floor` job keeps the packs of its own complete checkout in the
Actions cache, and the other jobs put them in place first. The unchanged
`actions/checkout` then fetches only what changed since.

Only Git packs and refs are kept, never a config, a hook or a credential. A
missing, partial or damaged copy means the old checkout from an empty folder.
`tests/a-publish-checkout-starts-from-kept-packs.law.test.ts` runs the job's own
commands on a real repository, in each of those cases.
