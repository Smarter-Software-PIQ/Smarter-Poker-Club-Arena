# tests/a-publish-checkout-starts-from-kept-packs.law.test.ts

Every job of `publish-club-arena-client.yml` that needs the complete repository (`client-tests`, `build-and-store`, `publication-floor`) puts the packs an earlier publication kept in place before the unchanged complete `actions/checkout`, so Git fetches only what changed since; only packs and refs are kept (never a config, a hook or a credential), one job keeps them once a week from a checkout that started from nothing, and missing, partial or damaged packs mean the old empty-folder checkout, never a failed publication.
